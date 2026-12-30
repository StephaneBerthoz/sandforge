import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { describesNoField } from '../../core/metadata/describesNoField.js';
import { ForgeExecutor, ForgeAbortedError } from './ForgeExecutor.js';
import { partialSummaryOf } from './interruptedRun.js';
import { finishedRunStatus } from './runResult.js';
import type {
  ForgeExecutorDeps,
  ForgeProgressEvent,
  FieldInfo,
  ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { forgeRequestPartsOf, writePlanOf } from './ForgeRunGate.js';
import type { ForgeGraph, ForgeGraphNode, ForgeGraphEdge } from '@sandforge/shared';
import { forgeRunLinkedKept, STANDARD_PRICEBOOK_SOQL } from '@sandforge/shared';
import { logger } from '../../logger.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Default field metadata returned by describeFields mock. */
const DEFAULT_FIELDS: FieldInfo[] = [
  { name: 'Id', queryable: true, createable: false, isReference: false },
  { name: 'Name', queryable: true, createable: true, isReference: false },
];

function createMockDeps(): ForgeExecutorDeps {
  return {
    queryRecords: vi.fn<ForgeExecutorDeps['queryRecords']>().mockResolvedValue([
      { Id: '001OLD1', Name: 'Record 1' },
      { Id: '001OLD2', Name: 'Record 2' },
    ]),
    insertRecords: vi.fn<ForgeExecutorDeps['insertRecords']>().mockResolvedValue([
      { id: '001NEW1', success: true, errors: [] },
      { id: '001NEW2', success: true, errors: [] },
    ]),
    describeFields: vi.fn<ForgeExecutorDeps['describeFields']>().mockResolvedValue(DEFAULT_FIELDS),
  };
}

function makeNode(objectApiName: string, overrides?: Partial<ForgeGraphNode>): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 2,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
    ...overrides,
  };
}

function makeGraph(nodes: ForgeGraphNode[], edges: ForgeGraphEdge[] = []): ForgeGraph {
  const totalRecords = nodes.reduce((s, n) => s + n.recordCount, 0);
  return {
    nodes,
    edges,
    totalRecords,
    estimatedSizeMB: totalRecords * 0.001,
    estimatedDurationSeconds: totalRecords * 0.01,
  };
}

/**
 * The note a run ends with for rows of `objectApiName` written with `field`
 * empty, the record it points at — of `parent` — not in the clone.
 */
function leftEmptyOutsideTheClone(
  objectApiName: string,
  field: string,
  parent: string,
  rows: number,
) {
  return {
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${field} → ${parent} (${rows} record${rows === 1 ? '' : 's'})`,
        messages: [
          `Written with the lookup empty: the ${parent} record it points at is not in the clone.`,
        ],
      },
    ],
  };
}

describe('ForgeExecutor', () => {
  let deps: ForgeExecutorDeps;
  let executor: ForgeExecutor;
  let progressEvents: ForgeProgressEvent[];

  function onProgress(event: ForgeProgressEvent): void {
    progressEvents.push(event);
  }

  beforeEach(() => {
    deps = createMockDeps();
    executor = new ForgeExecutor(deps);
    progressEvents = [];
  });

  describe('basic execution', () => {
    it('should execute a single-node graph successfully', async () => {
      const graph = makeGraph([makeNode('Account')]);
      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.successCount).toBe(2);
      expect(summary.failedCount).toBe(0);
      expect(summary.skippedCount).toBe(0);
    });

    it('should describe fields and query records from source org', async () => {
      const graph = makeGraph([makeNode('Account')]);
      await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(deps.describeFields).toHaveBeenCalledWith('src', 'Account');
      expect(deps.queryRecords).toHaveBeenCalledWith(
        'src',
        'SELECT Id, Name FROM Account',
        expect.any(Function),
      );
    });

    it('reports an object whose source read stopped on a bound', async () => {
      // The read is capped at 50 000 records / 500 pages. A clone cut short
      // there used to finish as a plain success, with the shortfall written
      // only to the output channel.
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, _soql, onTruncated) => {
        onTruncated?.();
        return [{ Id: '001OLD1', Name: 'Record 1' }];
      });
      const graph = makeGraph([makeNode('Account'), makeNode('Contact')]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.truncatedObjects).toEqual(['Account', 'Contact']);
    });

    it('reports no truncation when every read reached the end of its cursor', async () => {
      const graph = makeGraph([makeNode('Account')]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.truncatedObjects).toEqual([]);
    });

    it('writes none of an object the source does not describe, or describes without a field, and says why', async () => {
      for (const [answer, said] of [
        [async () => [], describesNoField('Contact', 'source org')],
        [
          async () => {
            throw new Error('socket hang up');
          },
          'socket hang up',
        ],
      ] as const) {
        vi.mocked(deps.insertRecords).mockClear();
        vi.mocked(deps.queryRecords).mockClear();
        vi.mocked(deps.describeFields).mockImplementation(async (orgId, objectName) =>
          orgId === 'src' && objectName === 'Contact' ? answer() : DEFAULT_FIELDS,
        );
        const graph = makeGraph([makeNode('Account'), makeNode('Contact')]);

        const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', onProgress);

        expect(vi.mocked(deps.insertRecords).mock.calls.map(([, object]) => object)).toEqual([
          'Account',
        ]);
        const read = vi.mocked(deps.queryRecords).mock.calls.map(([, soql]) => soql);
        expect(read).toContain('SELECT Id, Name FROM Account');
        expect(read.filter((soql) => soql.includes('FROM Contact'))).toEqual([]);
        const errors = summary.errors.filter((e) => e.objectApiName === 'Contact');
        expect(errors.flatMap((e) => e.samples.flatMap((s) => s.messages))).toContain(said);
        expect(finishedRunStatus(summary)).toBe('partial');
      }
    });

    it('makes the addresses and the numbers of an object unreachable by its source describe when the target does not describe it', async () => {
      const fields: FieldInfo[] = [
        { name: 'Id', queryable: true, createable: false, isReference: false, type: 'id' },
        { name: 'Email', queryable: true, createable: true, isReference: false, type: 'email' },
      ];
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: '003OLD1', Email: 'ilse@quorvath.example' },
      ]);
      for (const answer of [
        async (): Promise<FieldInfo[]> => {
          throw new Error('socket hang up');
        },
        async (): Promise<FieldInfo[]> => [],
      ]) {
        vi.mocked(deps.insertRecords).mockClear();
        vi.mocked(deps.describeFields).mockImplementation(async (orgId) =>
          orgId === 'src' ? fields : answer(),
        );

        await new ForgeExecutor(deps).execute(
          makeGraph([makeNode('Contact')]),
          'src',
          'tgt',
          onProgress,
        );

        const sent = vi.mocked(deps.insertRecords).mock.calls.flatMap(([, , records]) => records);
        expect(sent).toEqual([{ Email: 'ilse@quorvath.example.invalid' }]);
      }
    });

    it('should insert only createable fields into target org', async () => {
      const graph = makeGraph([makeNode('Account')]);
      await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(deps.insertRecords).toHaveBeenCalledWith('tgt', 'Account', [
        { Name: 'Record 1' },
        { Name: 'Record 2' },
      ]);
    });
  });

  describe('the calls a run makes', () => {
    /**
     * Deps that count one request for each read, write and describe asked of
     * them, from `before`: what discovery had sent through the same deps.
     */
    function countingDeps(before: number): ForgeExecutorDeps {
      let sent = before;
      const base = createMockDeps();
      return {
        ...base,
        queryRecords: async (...args) => {
          sent++;
          return base.queryRecords(...args);
        },
        insertRecords: async (...args) => {
          sent++;
          return base.insertRecords(...args);
        },
        updateRecords: async (_orgId, _objectName, records) => {
          sent++;
          return records.map((r) => ({ id: String(r['Id']), success: true, errors: [] }));
        },
        describeFields: async (...args) => {
          sent++;
          return base.describeFields(...args);
        },
        requestsSent: () => sent,
      };
    }

    /** The requests `deps` counted, less those sent before the run. */
    const sentSince = (deps: ForgeExecutorDeps, before: number): number =>
      (deps.requestsSent?.() ?? 0) - before;

    it('counts the requests its deps sent from its start to its end, and none sent before', async () => {
      // The results added up discovery's estimate of each node instead: 0 for
      // a starter template's graph, whatever the run read and wrote.
      const counting = countingDeps(7);
      const graph = makeGraph([
        makeNode('Account', { estimatedApiCalls: 0 }),
        makeNode('Contact', { level: 1, estimatedApiCalls: 0 }),
      ]);

      const summary = await new ForgeExecutor(counting).execute(graph, 'src', 'tgt', onProgress);

      expect(summary.apiCalls).toBe(sentSince(counting, 7));
      // Two objects, each described and read from the source and written to
      // the target: none of it is free.
      expect(summary.apiCalls).toBeGreaterThanOrEqual(4);
    });

    it('counts the requests of the second pass', async () => {
      // A self-lookup is nullified at insert and filled in by an update.
      const counting = countingDeps(0);
      const fields: FieldInfo[] = [
        ...DEFAULT_FIELDS,
        {
          name: 'ParentId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Account'],
          nillable: true,
        },
      ];
      const updates = vi.fn(counting.updateRecords);
      const deps: ForgeExecutorDeps = {
        ...counting,
        describeFields: async (...args) => {
          await counting.describeFields(...args);
          return fields;
        },
        queryRecords: async (...args) => {
          await counting.queryRecords(...args);
          return [
            { Id: '001OLD1', Name: 'Parent', ParentId: null },
            { Id: '001OLD2', Name: 'Child', ParentId: '001OLD1' },
          ];
        },
        updateRecords: updates,
      };

      const summary = await new ForgeExecutor(deps).execute(
        makeGraph([makeNode('Account')]),
        'src',
        'tgt',
        onProgress,
      );

      expect(updates).toHaveBeenCalled();
      expect(summary.apiCalls).toBe(sentSince(deps, 0));
    });

    it('keeps the requests a run had sent with the error it stops on', async () => {
      const counting = countingDeps(3);
      const executorStopping = new ForgeExecutor({
        ...counting,
        insertRecords: async (...args) => {
          const written = await counting.insertRecords(...args);
          executorStopping.abort();
          return written;
        },
      });
      const graph = makeGraph([makeNode('Account'), makeNode('Contact', { level: 1 })]);

      const error = await executorStopping
        .execute(graph, 'src', 'tgt', onProgress)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ForgeAbortedError);
      expect(partialSummaryOf(error)?.apiCalls).toBe(sentSince(counting, 3));
    });

    it('says nothing of its calls when its deps count none', async () => {
      const summary = await executor.execute(
        makeGraph([makeNode('Account')]),
        'src',
        'tgt',
        onProgress,
      );

      expect(summary).not.toHaveProperty('apiCalls');
    });
  });

  describe('topological ordering', () => {
    it('should process parent before child', async () => {
      const insertOrder: string[] = [];
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objectName) => {
        insertOrder.push(objectName);
        return [{ id: '001NEW', success: true, errors: [] }];
      });
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '001OLD', Name: 'Rec' }]);

      const graph = makeGraph(
        [makeNode('Contact'), makeNode('Account')],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
      );

      await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(insertOrder.indexOf('Account')).toBeLessThan(insertOrder.indexOf('Contact'));
    });

    it('writes a full-table cycle in the order its required lookup sets', async () => {
      // A quote cannot be written without its opportunity, which points back
      // at the quote synced to it. Discovery met the quote first, and a
      // full-table run wrote the cycle in the order the graph held it: the
      // quote went first and the platform refused it for want of the
      // opportunity, where the plan and a record-scoped run write the
      // opportunity first and fill in its lookup to the quote afterwards.
      const insertOrder: string[] = [];
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objectName) => {
        insertOrder.push(objectName);
        return [{ id: '001NEW', success: true, errors: [] }];
      });
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '001OLD', Name: 'Rec' }]);
      const graph = makeGraph(
        [makeNode('Quote'), makeNode('Opportunity')],
        [
          {
            sourceObject: 'Opportunity',
            targetObject: 'Quote',
            relationshipName: 'Opportunity',
            type: 'lookup',
            required: true,
          },
          {
            sourceObject: 'Quote',
            targetObject: 'Opportunity',
            relationshipName: 'SyncedQuote',
            type: 'lookup',
          },
        ],
      );

      await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(insertOrder).toEqual(['Opportunity', 'Quote']);
    });
  });

  describe('ID remapping', () => {
    it('should remap lookup fields in child records', async () => {
      vi.mocked(deps.describeFields).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'Name', queryable: true, createable: true, isReference: false },
          ];
        }
        // Contact has AccountId as a lookup reference field
        return [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          { name: 'Name', queryable: true, createable: true, isReference: false },
          { name: 'AccountId', queryable: true, createable: true, isReference: true },
        ];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, soql) => {
        if (soql.includes('FROM Account')) {
          return [{ Id: '001PARENT', Name: 'Acme' }];
        }
        return [{ Id: '003CHILD', AccountId: '001PARENT', Name: 'John' }];
      });
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return [{ id: '001NEWPARENT', success: true, errors: [] }];
        }
        return [{ id: '003NEWCHILD', success: true, errors: [] }];
      });

      const graph = makeGraph(
        [makeNode('Account', { recordCount: 1 }), makeNode('Contact', { recordCount: 1 })],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
      );

      await executor.execute(graph, 'src', 'tgt', onProgress);

      // Second insertRecords call (Contact) should have remapped AccountId
      const contactInsertCall = vi
        .mocked(deps.insertRecords)
        .mock.calls.find((call) => call[1] === 'Contact');
      expect(contactInsertCall).toBeDefined();
      const contactRecords = contactInsertCall![2];
      expect(contactRecords[0].AccountId).toBe('001NEWPARENT');
    });

    it('should track remap count in summary', async () => {
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '001X', Name: 'Rec' }]);
      vi.mocked(deps.insertRecords).mockResolvedValue([{ id: '001Y', success: true, errors: [] }]);

      const graph = makeGraph([makeNode('Account', { recordCount: 1 })]);
      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.remapCount).toBe(1);
    });
  });

  describe('excluded nodes', () => {
    it('should skip nodes that are not included', async () => {
      const graph = makeGraph([makeNode('Account', { included: false })]);
      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.skippedCount).toBe(1);
      expect(summary.successCount).toBe(0);
      expect(deps.queryRecords).not.toHaveBeenCalled();
    });

    it('should emit skipped progress for excluded nodes', async () => {
      const graph = makeGraph([makeNode('Account', { included: false })]);
      await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(progressEvents).toHaveLength(1);
      expect(progressEvents[0].status).toBe('skipped');
    });

    /** The message the skip of `objectName` gave. */
    const skipOf = (objectName: string): string | undefined =>
      progressEvents.find((e) => e.objectName === objectName && e.status === 'skipped')?.message;

    it('says the error discovery left an object out for, and nothing more for one left out without', async () => {
      // Discovery keeps an object it could not count in the graph, excluded,
      // with the error the org gave. Its skip said "(excluded)" only, as the
      // skip of an empty table does: run between two sandboxes, fourteen such
      // lines named no reason.
      const graph = makeGraph([
        makeNode('Account', { included: false, recordCount: 0 }),
        makeNode('EmailStatus', {
          included: false,
          recordCount: 0,
          status: 'error',
          errors: [
            'Record count unavailable: INVALID_TYPE_FOR_OPERATION: entity type EmailStatus does not support query',
          ],
        }),
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(skipOf('EmailStatus')).toBe(
        'Skipped EmailStatus (excluded: Record count unavailable: INVALID_TYPE_FOR_OPERATION: ' +
          'entity type EmailStatus does not support query)',
      );
      expect(skipOf('Account')).toBe('Skipped Account (excluded)');
    });

    it('says the error of an object left out on the one line of its skip', async () => {
      // An error from Salesforce can run over several lines — the statement,
      // a caret under the column — and the clone command prints one per object.
      const graph = makeGraph([
        makeNode('Contact', {
          included: false,
          recordCount: 0,
          status: 'error',
          errors: [
            "Record count unavailable: INVALID_FIELD: \nSELECT COUNT() FROM Contact WHERE (Bogus__c = 'x')\n" +
              "                                   ^\nERROR at Row:1:Column:36\nNo such column 'Bogus__c' on entity 'Contact'.",
          ],
        }),
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(skipOf('Contact')).toBe(
        "Skipped Contact (excluded: Record count unavailable: INVALID_FIELD: SELECT COUNT() FROM Contact WHERE (Bogus__c = 'x') " +
          "^ ERROR at Row:1:Column:36 No such column 'Bogus__c' on entity 'Contact'.)",
      );
    });
  });

  describe('error handling', () => {
    it('should handle insert failures', async () => {
      vi.mocked(deps.insertRecords).mockResolvedValue([
        { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING'] },
        { id: '001NEW', success: true, errors: [] },
      ]);

      const graph = makeGraph([makeNode('Account')]);
      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.successCount).toBe(1);
      expect(summary.failedCount).toBe(1);
    });

    it('should mark children as skipped when a parent they require completely fails', async () => {
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return [
            { id: '', success: false, errors: ['FAIL'] },
            { id: '', success: false, errors: ['FAIL'] },
          ];
        }
        return [{ id: '003NEW', success: true, errors: [] }];
      });

      // Required: any failed parent used to skip the children, and a child
      // that can do without it is now written with that lookup left empty.
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact')],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
            required: true,
          },
        ],
      );

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.skippedCount).toBe(1); // Contact skipped
      expect(summary.failedCount).toBe(2); // Account records
    });

    it('does not skip children of a parent the target already held', async () => {
      // DUPLICATE_VALUE is a unique index refusing a row that is there. The
      // child's lookup resolves to something real, so the subtree is not
      // orphaned and must not be dropped.
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objectName) => {
        if (objectName === 'Account') {
          return [
            { id: '', success: false, errors: ['DUPLICATE_VALUE: duplicate value found'] },
            { id: '', success: false, errors: ['DUPLICATE_VALUE: duplicate value found'] },
          ];
        }
        return [
          { id: '003NEW1', success: true, errors: [] },
          { id: '003NEW2', success: true, errors: [] },
        ];
      });

      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact')],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
      );

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.skippedCount).toBe(0);
      // The rows were still not written, and the run still says so.
      expect(summary.failedCount).toBe(2);
      expect(vi.mocked(deps.insertRecords).mock.calls.some((c) => c[1] === 'Contact')).toBe(true);
    });

    describe('a parent that mostly failed', () => {
      // Required: only a parent the rows cannot be written without takes them
      // down. A failed optional one leaves the lookup at it empty instead.
      const accountToContact: ForgeGraphEdge = {
        sourceObject: 'Account',
        targetObject: 'Contact',
        relationshipName: 'Contacts',
        type: 'lookup',
        required: true,
      };

      /** Ten Accounts of which `failures` are refused by the target org. */
      function failAccounts(failures: number): void {
        vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) =>
          soql.includes('FROM Account')
            ? Array.from({ length: 10 }, (_, i) => ({ Id: `001OLD${i}`, Name: `A${i}` }))
            : [{ Id: '003OLD1', Name: 'C' }],
        );
        vi.mocked(deps.insertRecords).mockImplementation(async (_o, objectName, recs) =>
          recs.map((_, i) =>
            objectName === 'Account' && i < failures
              ? { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] }
              : { id: `NEW${objectName}${i}`, success: true, errors: [] },
          ),
        );
      }

      it('writes the children whose parent went in when 7 of 10 parent records failed, and holds back the others', async () => {
        // Skipped whole, a real whole-org clone lost four order lines whose
        // two prices had gone in, 34 orphan prices of 44 having been refused.
        failAccounts(7);
        vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) =>
          soql.includes('FROM Account')
            ? Array.from({ length: 10 }, (_, i) => ({ Id: `001OLD${i}`, Name: `A${i}` }))
            : [0, 1, 8, 9].map((i) => ({
                Id: `003OLD${i}`,
                Name: `C${i}`,
                AccountId: `001OLD${i}`,
              })),
        );
        vi.mocked(deps.describeFields).mockImplementation(async (_org, object) =>
          object === 'Contact'
            ? [
                ...DEFAULT_FIELDS,
                {
                  name: 'AccountId',
                  queryable: true,
                  createable: true,
                  isReference: true,
                  referenceTo: ['Account'],
                  nillable: false,
                },
              ]
            : DEFAULT_FIELDS,
        );
        const graph = makeGraph(
          [makeNode('Account', { recordCount: 10 }), makeNode('Contact', { recordCount: 4 })],
          [accountToContact],
        );

        const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

        const contactsSent = vi
          .mocked(deps.insertRecords)
          .mock.calls.filter((c) => c[1] === 'Contact')
          .flatMap((c) => c[2].map((row) => row['Name']));
        expect(contactsSent).toEqual(['C8', 'C9']);
        expect(summary.successCount).toBe(5);
        expect(summary.failedCount).toBe(9);
        expect(summary.skippedCount).toBe(0);
        const accountEnd = progressEvents.filter((e) => e.objectName === 'Account').pop();
        expect(accountEnd?.status).toBe('error');
        expect(accountEnd?.message).toMatch(
          /^7\/10 Account records failed \(>50%\) — the records that cannot be written without one of those not written are held back$/,
        );
        expect(summary.errors).toContainEqual({
          objectApiName: 'Contact',
          stage: 'scope',
          failedCount: 2,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: 'AccountId → Account (2 records)',
              messages: [
                'Not written: AccountId may not be left empty, and the Account it points at failed in this run.',
                // The accounts the two contacts name, and what refused each.
                'Account 001OLD0: FIELD_CUSTOM_VALIDATION_EXCEPTION',
                'Account 001OLD1: FIELD_CUSTOM_VALIDATION_EXCEPTION',
              ],
            },
          ],
        });
      });

      it('names the children it skipped among the errors when every parent record failed, counting none of the records it never read', async () => {
        // Said on its line alone, the object was in no report of the run, and
        // the entry of a run that lost it read as one that never met it. A
        // run of whole tables skips it before its read: the graph's count is
        // discovery's, and the run never learned how many it would have written.
        failAccounts(10);
        const graph = makeGraph(
          [makeNode('Account', { recordCount: 10 }), makeNode('Contact', { recordCount: 40 })],
          [accountToContact],
        );

        const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

        expect(summary.skippedCount).toBe(1);
        expect(vi.mocked(deps.insertRecords).mock.calls.map((c) => c[1])).toEqual(['Account']);
        expect(summary.errors).toContainEqual({
          objectApiName: 'Contact',
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          skipped: true,
          samples: [
            {
              recordSummary: '(node-level skip)',
              messages: [
                'Not written: its records cannot be written without Account, which failed in this run.',
                'Skipped before its records were read: how many there were is not known.',
              ],
            },
          ],
        });
        // The accounts the target refused, and no more.
        expect(summary.failedCount).toBe(10);
        expect(
          progressEvents.find((e) => e.objectName === 'Contact' && e.status === 'skipped')?.message,
        ).toBe('Skipped Contact (parent failed)');
      });

      it('still clones the children when 4 of 10 parent records failed', async () => {
        failAccounts(4);
        const graph = makeGraph(
          [makeNode('Account', { recordCount: 10 }), makeNode('Contact')],
          [accountToContact],
        );

        const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

        expect(summary.successCount).toBe(7);
        expect(summary.failedCount).toBe(4);
        expect(summary.skippedCount).toBe(0);
        expect(vi.mocked(deps.insertRecords).mock.calls.map((c) => c[1])).toEqual([
          'Account',
          'Contact',
        ]);
        const accountEnd = progressEvents.filter((e) => e.objectName === 'Account').pop();
        expect(accountEnd?.status).toBe('done');
      });
    });

    describe('a parent that failed in a run that reads whole tables', () => {
      const ACCOUNT = '001000000000001AAA';
      const TERRITORY = 'a0T000000000001AAA';
      const idField: FieldInfo = {
        name: 'Id',
        queryable: true,
        createable: false,
        isReference: false,
      };
      const text = (name: string): FieldInfo => ({
        name,
        queryable: true,
        createable: true,
        isReference: false,
      });
      const lookup = (name: string, target: string, required = false): FieldInfo => ({
        name,
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: [target],
        nillable: !required,
      });

      /**
       * A run of whole tables — no record to start from, so ids are kept as
       * they are by default — whose accounts the target refuses, every one. A
       * contact can do without its account and names a territory the run does
       * not write, which the target holds; a contract cannot do without its
       * account, which only its field says: the graph's edge is that of a
       * lookup discovery never walked.
       */
      async function runWithAccountsRefused() {
        const tables: Record<string, Array<Record<string, unknown>>> = {
          Account: [{ Id: ACCOUNT, Name: 'Acme' }],
          Contact: [
            {
              Id: '003000000000001AAA',
              LastName: 'Doe',
              AccountId: ACCOUNT,
              Territory__c: TERRITORY,
            },
          ],
          Contract: [{ Id: '800000000000001AAA', Name: 'Frame', AccountId: ACCOUNT }],
        };
        const fields: Record<string, FieldInfo[]> = {
          Account: [idField, text('Name')],
          Contact: [
            idField,
            text('LastName'),
            lookup('AccountId', 'Account'),
            lookup('Territory__c', 'Territory__c'),
          ],
          Contract: [idField, text('Name'), lookup('AccountId', 'Account', true)],
        };
        vi.mocked(deps.describeFields).mockImplementation(
          async (_org, object) => fields[object] ?? [idField],
        );
        vi.mocked(deps.queryRecords).mockImplementation(async (org, soql) => {
          const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
          if (org === 'src') return (tables[object] ?? []).map((row) => ({ ...row }));
          // The target holds the territory, asked for by id.
          return object === 'Territory__c' && soql.includes(`'${TERRITORY}'`)
            ? [{ Id: TERRITORY }]
            : [];
        });
        vi.mocked(deps.insertRecords).mockImplementation(async (_org, object, rows) =>
          rows.map((_, i) =>
            object === 'Account'
              ? { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'] }
              : { id: `${object}NEW${i}`, success: true, errors: [] },
          ),
        );
        deps.updateRecords = vi.fn<NonNullable<ForgeExecutorDeps['updateRecords']>>(
          async (_org, _object, rows) =>
            rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
        );
        const graph = makeGraph(
          [
            makeNode('Account', { recordCount: 1 }),
            makeNode('Contact', { recordCount: 1 }),
            makeNode('Contract', { recordCount: 1 }),
          ],
          [
            {
              sourceObject: 'Account',
              targetObject: 'Contact',
              relationshipName: 'Contacts',
              type: 'lookup',
            },
            {
              sourceObject: 'Account',
              targetObject: 'Contract',
              relationshipName: 'Contracts',
              type: 'lookup',
            },
          ],
        );

        const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', onProgress);
        const sent = (object: string): Array<Record<string, unknown>> =>
          vi
            .mocked(deps.insertRecords)
            .mock.calls.filter((call) => call[1] === object)
            .flatMap((call) => call[2]);
        return { summary, sent };
      }

      it('writes a child that can do without the parent, its lookup at it left empty and reported', async () => {
        // Skipped like any child of a failed parent, the contact was lost for
        // a lookup it may leave empty. Written with the source id kept, as a
        // run of whole tables keeps ids, it would name an account the target
        // never received.
        const { summary, sent } = await runWithAccountsRefused();

        expect(sent('Contact')).toHaveLength(1);
        expect(sent('Contact')[0]).not.toHaveProperty('AccountId');
        const pass2 = summary.errors.find((e) => e.objectApiName === '__pass2__');
        expect(pass2?.failedCount).toBe(1);
        expect(pass2?.samples[0].messages[0]).toContain("'AccountId'");
        expect(pass2?.samples[0].messages[0]).toContain(ACCOUNT);
      });

      it('still skips a child that cannot be written without the parent', async () => {
        const { summary, sent } = await runWithAccountsRefused();

        expect(sent('Contract')).toEqual([]);
        expect(summary.skippedCount).toBe(1);
        expect(
          progressEvents.find((e) => e.objectName === 'Contract' && e.status === 'skipped')
            ?.message,
        ).toContain('parent failed');
      });

      it('keeps the id a lookup gives of a parent that did not fail, which the target holds', async () => {
        const { sent } = await runWithAccountsRefused();

        expect(sent('Contact')[0]?.['Territory__c']).toBe(TERRITORY);
      });
    });

    it('counts the rows it read as failed when a node fails before any is written, not the count on the graph', async () => {
      // The graph's count is discovery's: zero on a template's graph, the
      // whole table for an object a scoped clone reads a few rows of.
      deps.anonymize = () => {
        throw new Error('The anonymizer stopped');
      };
      const graph = makeGraph([makeNode('Account', { recordCount: 50 })]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        anonymization: { fields: { Account: ['Name'] }, methods: {} },
      });

      expect(vi.mocked(deps.insertRecords)).not.toHaveBeenCalled();
      expect(summary.failedCount).toBe(2);
      expect(summary.errors).toEqual([
        {
          objectApiName: 'Account',
          stage: 'query',
          failedCount: 2,
          attemptedCount: 2,
          samples: [
            {
              recordSummary: '(stage failed before insert)',
              messages: ['The anonymizer stopped'],
            },
          ],
        },
      ]);
    });

    it('should handle thrown errors during query', async () => {
      vi.mocked(deps.queryRecords).mockRejectedValue(new Error('Connection lost'));

      const graph = makeGraph([makeNode('Account')]);
      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.failedCount).toBe(2); // node recordCount
      const errorEvent = progressEvents.find((e) => e.status === 'error');
      expect(errorEvent).toBeDefined();
      expect(errorEvent?.message).toContain('Connection lost');
    });
  });

  describe('progress events', () => {
    it('should emit scanning, running, and done events for a successful node', async () => {
      const graph = makeGraph([makeNode('Account')]);
      await executor.execute(graph, 'src', 'tgt', onProgress);

      const statuses = progressEvents.map((e) => e.status);
      expect(statuses).toContain('scanning');
      expect(statuses).toContain('running');
      expect(statuses).toContain('done');
    });

    it('should include object name in all progress events', async () => {
      const graph = makeGraph([makeNode('Account')]);
      await executor.execute(graph, 'src', 'tgt', onProgress);

      for (const event of progressEvents) {
        expect(event.objectName).toBe('Account');
      }
    });
  });

  describe('batching', () => {
    it('should batch inserts for large record sets', async () => {
      // Create 500 records
      const records = Array.from({ length: 500 }, (_, i) => ({
        Id: `001OLD${i}`,
        Name: `Record ${i}`,
      }));
      vi.mocked(deps.queryRecords).mockResolvedValue(records);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });

      const graph = makeGraph([makeNode('Account', { recordCount: 500, batchStrategy: 'rest' })]);
      await executor.execute(graph, 'src', 'tgt', onProgress);

      // REST batch size is 200, so 500 records = ceil(500/200) = 3 batches
      expect(deps.insertRecords).toHaveBeenCalledTimes(3);

      // First batch should have 200 records
      const firstCall = vi.mocked(deps.insertRecords).mock.calls[0];
      expect(firstCall[2]).toHaveLength(200);

      // Last batch should have 100 records (500 - 200 - 200)
      const lastCall = vi.mocked(deps.insertRecords).mock.calls[2];
      expect(lastCall[2]).toHaveLength(100);
    });

    it('should emit progress for each batch', async () => {
      const records = Array.from({ length: 400 }, (_, i) => ({
        Id: `001OLD${i}`,
        Name: `Record ${i}`,
      }));
      vi.mocked(deps.queryRecords).mockResolvedValue(records);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });

      const graph = makeGraph([makeNode('Account', { recordCount: 400, batchStrategy: 'rest' })]);
      await executor.execute(graph, 'src', 'tgt', onProgress);

      // Should have batch progress events with 'running' status
      const runningEvents = progressEvents.filter((e) => e.status === 'running');
      expect(runningEvents.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('anonymization', () => {
    /** Contacts as the source holds them, with the fields a PII scan selects. */
    function contactsWithEmail(): void {
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false, type: 'id' },
        { name: 'LastName', queryable: true, createable: true, isReference: false, type: 'string' },
        { name: 'Email', queryable: true, createable: true, isReference: false, type: 'email' },
        { name: 'Phone', queryable: true, createable: true, isReference: false, type: 'phone' },
      ]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: '003OLD1', LastName: 'Source One', Email: 'one@source.com', Phone: '0102030405' },
        { Id: '003OLD2', LastName: 'Source Two', Email: 'two@source.com', Phone: '0607080910' },
      ]);
    }

    /** The rows the run sent to the target for its first insert. */
    function inserted(): Array<Record<string, unknown>> {
      return vi.mocked(deps.insertRecords).mock.calls[0][2];
    }

    it('anonymizes the fields selected on the node, each with the method of its category', async () => {
      contactsWithEmail();
      const graph = makeGraph([makeNode('Contact', { anonymizeFields: ['Email', 'Phone'] })]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        anonymization: {
          fields: { Contact: ['Email', 'Phone'] },
          methods: { email: 'fake', phone: 'redact' },
        },
      });

      const rows = inserted();
      // A fake address, and a different person for each record, delivered nowhere.
      expect(rows.map((r) => r['Email'])).not.toContain('one@source.com');
      expect(rows.map((r) => r['Email'])).not.toContain('two@source.com');
      expect(String(rows[0]['Email'])).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/);
      // The method Review chose for phones, not the default mask.
      expect(rows.map((r) => r['Phone'])).toEqual(['[REDACTED]', '[REDACTED]']);
      // A field nobody selected goes as the source holds it, and no row gains an Id.
      expect(rows.map((r) => r['LastName'])).toEqual(['Source One', 'Source Two']);
      expect(rows.every((r) => !('Id' in r))).toBe(true);
    });

    it('draws each record from a persona of its own, so the rows stay distinct people', async () => {
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false, type: 'id' },
        { name: 'Email', queryable: true, createable: true, isReference: false, type: 'email' },
      ]);
      const sourceRows = Array.from({ length: 40 }, (_, i) => ({
        Id: `003OLD${String(i).padStart(3, '0')}`,
        Email: `person${i}@source.com`,
      }));
      vi.mocked(deps.queryRecords).mockResolvedValue(sourceRows);
      vi.mocked(deps.insertRecords).mockImplementation(async (_org, _obj, recs) =>
        recs.map((_, i) => ({ id: `003NEW${i}`, success: true, errors: [] })),
      );
      const graph = makeGraph([makeNode('Contact', { recordCount: 40 })]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        anonymization: { fields: { Contact: ['Email'] }, methods: {} },
      });

      // A cleaned row has no Id: keyed by nothing, all forty were one person.
      const emails = new Set(inserted().map((r) => r['Email']));
      expect(emails.size).toBeGreaterThan(1);
    });

    it('anonymizes a field the org classifies in PCI with the method held for financial data', async () => {
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false, type: 'id' },
        { name: 'LastName', queryable: true, createable: true, isReference: false, type: 'string' },
        { name: 'Ref__c', queryable: true, createable: true, isReference: false, type: 'string' },
      ]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: '003OLD1', LastName: 'Source One', Ref__c: '4111 1111 1111 1111' },
      ]);
      const graph = makeGraph([makeNode('Contact')]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        anonymization: {
          fields: { Contact: ['Ref__c'] },
          methods: { financial: 'redact', other: 'nullify' },
          classes: { Contact: { Ref__c: 'PCI' } },
        },
      });

      // Its name says nothing: without its class, `other` would have emptied it.
      expect(inserted().map((r) => r['Ref__c'])).toEqual(['[REDACTED]']);
    });

    it('anonymizes a renamed field under the name it is written by', async () => {
      contactsWithEmail();
      const graph = makeGraph([makeNode('Contact')]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        fieldMappings: { Contact: { Phone: 'MobilePhone' } },
        anonymization: { fields: { Contact: ['Phone'] }, methods: { phone: 'redact' } },
      });

      expect(inserted().map((r) => r['MobilePhone'])).toEqual(['[REDACTED]', '[REDACTED]']);
    });

    it('writes every address under .invalid and every number a fictional one when the run asks for no anonymization', async () => {
      contactsWithEmail();
      const graph = makeGraph([makeNode('Contact', { anonymizeFields: ['Email'] })]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      const rows = inserted();
      expect(rows.map((r) => r['Email'])).toEqual([
        'one@source.com.invalid',
        'two@source.com.invalid',
      ]);
      // In the layout of the number each replaces, the national form here.
      for (const row of rows) expect(String(row['Phone'])).toMatch(/^063998\d{4}$/);
      // The rest as the source holds it: nothing is anonymized.
      expect(rows.map((r) => r['LastName'])).toEqual(['Source One', 'Source Two']);
      expect(summary.contactPoints).toEqual({
        neutralized: true,
        fields: [
          { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 2 },
          { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 2 },
        ],
        values: 4,
      });
    });

    it('counts the emails and phones of the records it wrote alone, none of a record the target refused', async () => {
      contactsWithEmail();
      vi.mocked(deps.insertRecords).mockResolvedValue([
        { id: '003NEW1', success: true, errors: [] },
        { id: '', success: false, errors: ['STRING_TOO_LONG: Title: data value too large'] },
      ]);

      const summary = await executor.execute(
        makeGraph([makeNode('Contact')]),
        'src',
        'tgt',
        onProgress,
      );

      expect(inserted()).toHaveLength(2);
      expect(summary.contactPoints).toEqual({
        neutralized: true,
        fields: [
          { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 1 },
          { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 1 },
        ],
        values: 2,
      });
    });

    it('writes the source values when the run keeps contact points and asks for no anonymization', async () => {
      contactsWithEmail();
      const graph = makeGraph([makeNode('Contact', { anonymizeFields: ['Email'] })]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        keepContactPoints: true,
      });

      expect(inserted().map((r) => [r['Email'], r['Phone']])).toEqual([
        ['one@source.com', '0102030405'],
        ['two@source.com', '0607080910'],
      ]);
      expect(summary.contactPoints).toEqual({ neutralized: false, fields: [], values: 0 });
    });

    it('anonymizes a phone with the mask into a fictional number, keeping none of its digits, the opt-out or not', async () => {
      for (const keepContactPoints of [false, true]) {
        vi.mocked(deps.insertRecords).mockClear();
        contactsWithEmail();
        const graph = makeGraph([makeNode('Contact')]);

        await executor.execute(graph, 'src', 'tgt', onProgress, {
          keepContactPoints,
          anonymization: { fields: { Contact: ['Email', 'Phone'] }, methods: {} },
        });

        const rows = inserted();
        for (const row of rows) {
          expect(String(row['Phone'])).toMatch(/^063998\d{4}$/);
          expect(String(row['Email'])).toMatch(/@example\.invalid$/);
        }
        // A mask keeping each number's last digits would end both rows with
        // their own; one random draw of four digits matches a source's once
        // in ten thousand, both at once once in a hundred million.
        const keptOwn = [
          [rows[0], '0405'],
          [rows[1], '0910'],
        ].every(([row, last]) =>
          String((row as Record<string, unknown>)['Phone']).endsWith(last as string),
        );
        expect(keptOwn).toBe(false);
      }
    });

    it('neutralizes the text fields named for an address or a number, and never a checkbox or a picklist', async () => {
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false, type: 'id' },
        { name: 'LastName', queryable: true, createable: true, isReference: false, type: 'string' },
        {
          name: 'Notification_Email__c',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'string',
          length: 255,
        },
        {
          name: 'SMS_Number__c',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'string',
          length: 20,
        },
        {
          name: 'Email_Opt_Out__c',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'boolean',
        },
        {
          name: 'Phone_Type__c',
          queryable: true,
          createable: true,
          isReference: false,
          type: 'picklist',
        },
      ]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        {
          Id: '003OLD1',
          LastName: 'Source One',
          Notification_Email__c: 'one@source.com',
          SMS_Number__c: '+33 6 12 34 56 78',
          Email_Opt_Out__c: true,
          Phone_Type__c: 'Mobile',
        },
      ]);

      await executor.execute(makeGraph([makeNode('Contact')]), 'src', 'tgt', onProgress);

      expect(inserted()).toEqual([
        {
          LastName: 'Source One',
          Notification_Email__c: 'one@source.com.invalid',
          SMS_Number__c: expect.stringMatching(/^\+33 6 39 98 \d{2} \d{2}$/),
          Email_Opt_Out__c: true,
          Phone_Type__c: 'Mobile',
        },
      ]);
    });

    it('counts on a dry run what the rows would have had neutralized, and writes nothing', async () => {
      contactsWithEmail();
      const graph = makeGraph([makeNode('Contact')]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, { dryRun: true });

      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(summary.contactPoints).toEqual({
        neutralized: true,
        fields: [
          { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 2 },
          { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 2 },
        ],
        values: 4,
      });
    });

    it('hands the rows, their source ids and the selected fields to an injected anonymizer', async () => {
      contactsWithEmail();
      const anonymize = vi.fn<NonNullable<ForgeExecutorDeps['anonymize']>>((request) =>
        request.records.map((r) => ({ ...r, Email: 'x@example.com' })),
      );
      const anonExecutor = new ForgeExecutor({ ...deps, anonymize });
      const graph = makeGraph([makeNode('Contact'), makeNode('Account')]);

      await anonExecutor.execute(graph, 'src', 'tgt', onProgress, {
        anonymization: { fields: { Contact: ['Email'] }, methods: { email: 'hash' } },
      });

      // Account has nothing selected: it is not handed over at all.
      expect(anonymize).toHaveBeenCalledTimes(1);
      expect(anonymize.mock.calls[0][0]).toMatchObject({
        objectApiName: 'Contact',
        sourceIds: ['003OLD1', '003OLD2'],
        fields: [{ name: 'Email', type: 'email' }],
        methods: { email: 'hash' },
      });
      expect(inserted().map((r) => r['Email'])).toEqual(['x@example.com', 'x@example.com']);
    });
  });

  describe('pause and resume', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('should support pause and resume', async () => {
      vi.useFakeTimers();
      const records = Array.from({ length: 400 }, (_, i) => ({
        Id: `001OLD${i}`,
        Name: `Record ${i}`,
      }));
      vi.mocked(deps.queryRecords).mockResolvedValue(records);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });

      const graph = makeGraph([makeNode('Account', { recordCount: 400, batchStrategy: 'rest' })]);

      // Pause after first batch
      let batchCallCount = 0;
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        batchCallCount++;
        if (batchCallCount === 1) {
          // Pause after first batch, then resume in next tick
          executor.pause();
          setTimeout(() => executor.resume(), 10);
        }
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });

      const running = executor.execute(graph, 'src', 'tgt', onProgress);
      // Settle the first batch so the run is parked on the pause.
      await vi.advanceTimersByTimeAsync(0);
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10);
      const summary = await running;

      // Should complete all batches after resume
      expect(summary.successCount).toBe(400);
      expect(deps.insertRecords).toHaveBeenCalledTimes(2); // 200 + 200
    });

    it('writes nothing when paused before it was handed the run, until it is let go on', async () => {
      // The run is listed, and can be paused, while its checkpoint is taken
      // and its mute assigned: said paused then, it went on writing.
      vi.useFakeTimers();
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '001OLD0', Name: 'Record 0' }]);
      vi.mocked(deps.insertRecords).mockResolvedValue([
        { id: '001NEW0', success: true, errors: [] },
      ]);
      executor.pause();

      const running = executor.execute(
        makeGraph([makeNode('Account', { recordCount: 1, batchStrategy: 'rest' })]),
        'src',
        'tgt',
        onProgress,
      );
      await vi.advanceTimersByTimeAsync(50);
      expect(deps.insertRecords).not.toHaveBeenCalled();

      executor.resume();
      expect((await running).successCount).toBe(1);
    });

    it('should abort execution when abort is called', async () => {
      const records = Array.from({ length: 400 }, (_, i) => ({
        Id: `001OLD${i}`,
        Name: `Record ${i}`,
      }));
      vi.mocked(deps.queryRecords).mockResolvedValue(records);

      let batchCallCount = 0;
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        batchCallCount++;
        if (batchCallCount === 1) {
          executor.abort();
        }
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });

      const graph = makeGraph([makeNode('Account', { recordCount: 400, batchStrategy: 'rest' })]);

      // Abort must stop the run, not be absorbed as a node-level failure.
      // The previous expectation — an 'error' progress event and a normal
      // return — was the bug: the per-node catch swallowed the abort and the
      // loop moved on to the next object, still writing to the target org.
      await expect(executor.execute(graph, 'src', 'tgt', onProgress)).rejects.toThrow(
        ForgeAbortedError,
      );

      // Nothing may be written after the user pressed Abort.
      expect(batchCallCount).toBe(1);
    });

    it('should stop before the next object when aborted mid-graph', async () => {
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '001OLD1', Name: 'R1' }]);

      const written: string[] = [];
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objName, recs) => {
        written.push(objName);
        executor.abort();
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });

      const graph = makeGraph([
        makeNode('Account', { recordCount: 1, batchStrategy: 'rest' }),
        makeNode('Contact', { recordCount: 1, batchStrategy: 'rest' }),
      ]);

      await expect(executor.execute(graph, 'src', 'tgt', onProgress)).rejects.toThrow(
        ForgeAbortedError,
      );

      // The per-node abort guard is what stops the second object; without it
      // the loop advanced and Contact was written after the abort.
      expect(written).toEqual(['Account']);
    });

    it('keeps what an aborted run wrote with the error it throws', async () => {
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '001OLD1', Name: 'R1' }]);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        executor.abort();
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });
      const graph = makeGraph([
        makeNode('Account', { recordCount: 1, batchStrategy: 'rest' }),
        makeNode('Contact', { recordCount: 1, batchStrategy: 'rest' }),
      ]);

      const error = await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

      // The Account written before the abort is recorded with the run.
      expect(error).toBeInstanceOf(ForgeAbortedError);
      expect(partialSummaryOf(error)).toMatchObject({
        successCount: 1,
        remapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
      });
    });

    it('keeps what the first call of an object wrote when a cancel falls before its second', async () => {
      // 450 rows go out in three calls. The cancel lands during the first, so
      // the second call's checkpoint stops the node with 200 rows answered.
      const records = Array.from({ length: 450 }, (_, i) => ({
        Id: `001OLD${String(i).padStart(3, '0')}`,
        Name: `Record ${i}`,
      }));
      vi.mocked(deps.queryRecords).mockResolvedValue(records);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        executor.abort();
        return recs.map((_, i) =>
          i === 0
            ? { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'] }
            : { id: `001NEW${String(i).padStart(3, '0')}`, success: true, errors: [] },
        );
      });
      const graph = makeGraph([makeNode('Account', { recordCount: 450, batchStrategy: 'rest' })]);

      const error = await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

      expect(error).toBeInstanceOf(ForgeAbortedError);
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
      const partial = partialSummaryOf(error);
      const created = records.slice(1, 200).map((r) => r.Id);
      expect(partial?.createdByObject).toEqual([{ objectApiName: 'Account', sourceIds: created }]);
      expect(Object.keys(partial?.remapTable ?? {})).toEqual(created);
      expect(partial?.successCount).toBe(199);
      expect(partial?.failedCount).toBe(1);
      expect(partial?.errors).toEqual([
        {
          objectApiName: 'Account',
          stage: 'insert',
          failedCount: 1,
          attemptedCount: 200,
          samples: [
            {
              recordSummary: 'Name=Record 0',
              messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'],
            },
          ],
        },
      ]);
    });

    it('ends a node the cancel stopped before its first call on a line that says so', async () => {
      // Its last word was that it was inserting its records: the node never
      // ended, and nothing said none of them had been sent.
      vi.mocked(deps.describeFields).mockImplementation(async (org) => {
        if (org === 'tgt') executor.abort();
        return DEFAULT_FIELDS;
      });
      const graph = makeGraph([makeNode('Account', { batchStrategy: 'rest' })]);

      const error = await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

      expect(error).toBeInstanceOf(ForgeAbortedError);
      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(progressEvents.filter((e) => e.objectName === 'Account').pop()).toMatchObject({
        status: 'stopped',
        progress: 100,
        message: 'Stopped Account: 0 succeeded, 0 failed, 2 not sent',
      });
    });

    it('ends a node the cancel stopped between two calls on a line that says what it wrote', async () => {
      // Its last line was its first call's, a step on the way: nothing said
      // the node had stopped, nor how many of its rows were never sent.
      const records = Array.from({ length: 450 }, (_, i) => ({ Id: `001OLD${i}`, Name: `R${i}` }));
      vi.mocked(deps.queryRecords).mockResolvedValue(records);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        executor.abort();
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });
      const graph = makeGraph([makeNode('Account', { recordCount: 450, batchStrategy: 'rest' })]);

      await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

      // Stopped, not done: ended done, the graph drew it finished, the 250
      // rows it never sent aside.
      expect(progressEvents.filter((e) => e.objectName === 'Account').pop()).toMatchObject({
        status: 'stopped',
        message: 'Stopped Account: 200 succeeded, 0 failed, 250 not sent',
      });
    });

    it('ends a node the cancel stopped as a failure when most of what it sent failed', async () => {
      // The failure is what there is to act on; the line says it was stopped.
      const records = Array.from({ length: 450 }, (_, i) => ({ Id: `001OLD${i}`, Name: `R${i}` }));
      vi.mocked(deps.queryRecords).mockResolvedValue(records);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        executor.abort();
        return recs.map(() => ({
          id: '',
          success: false,
          errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'],
        }));
      });
      const graph = makeGraph([makeNode('Account', { recordCount: 450, batchStrategy: 'rest' })]);

      await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

      expect(progressEvents.filter((e) => e.objectName === 'Account').pop()).toMatchObject({
        status: 'error',
        message: 'Stopped Account: 0 succeeded, 200 failed, 250 not sent',
      });
    });

    it('says nothing new of a node the cancel reached before its write began', async () => {
      // The account's one call is answered after the cancel, and the account
      // is written whole; the run stops before the contact's turn.
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '001OLD1', Name: 'R1' }]);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        executor.abort();
        return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });
      const graph = makeGraph([
        makeNode('Account', { recordCount: 1, batchStrategy: 'rest' }),
        makeNode('Contact', { recordCount: 1, batchStrategy: 'rest' }),
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

      expect(progressEvents.filter((e) => e.objectName === 'Account').pop()).toMatchObject({
        status: 'done',
        message: 'Completed Account: 1 succeeded, 0 failed',
      });
      expect(progressEvents.filter((e) => e.objectName === 'Contact')).toEqual([]);
    });

    describe('the rows the cancel kept from the target, with what the run did', () => {
      it('counts those of a node it stopped between two calls as the line says them', async () => {
        // The line said 250 not sent; the tallies that go with the error, which
        // the audit trail records the run from, said the 200 written alone.
        const records = Array.from({ length: 450 }, (_, i) => ({
          Id: `001OLD${i}`,
          Name: `R${i}`,
        }));
        vi.mocked(deps.queryRecords).mockResolvedValue(records);
        vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
          executor.abort();
          return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
        });
        const graph = makeGraph([makeNode('Account', { recordCount: 450, batchStrategy: 'rest' })]);

        const error = await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

        expect(error).toBeInstanceOf(ForgeAbortedError);
        expect(partialSummaryOf(error)).toMatchObject({
          successCount: 200,
          notSentByObject: [{ objectApiName: 'Account', notSent: 250 }],
        });
      });

      it('counts every row of a node it stopped before its first call', async () => {
        vi.mocked(deps.describeFields).mockImplementation(async (org) => {
          if (org === 'tgt') executor.abort();
          return DEFAULT_FIELDS;
        });
        const graph = makeGraph([makeNode('Account', { batchStrategy: 'rest' })]);

        const error = await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

        expect(partialSummaryOf(error)?.notSentByObject).toEqual([
          { objectApiName: 'Account', notSent: 2 },
        ]);
      });

      it('counts none of a node written whole, nor of one whose turn never came', async () => {
        // No line says the contact's rows: the run stopped before its turn.
        vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '001OLD1', Name: 'R1' }]);
        vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
          executor.abort();
          return recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
        });
        const graph = makeGraph([
          makeNode('Account', { recordCount: 1, batchStrategy: 'rest' }),
          makeNode('Contact', { recordCount: 1, batchStrategy: 'rest' }),
        ]);

        const error = await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

        expect(error).toBeInstanceOf(ForgeAbortedError);
        expect(partialSummaryOf(error)).toBeDefined();
        expect(partialSummaryOf(error)?.notSentByObject).toBeUndefined();
      });
    });

    it('counts as failed a selling model refused as held and still waiting for its key when a cancel falls before the next call', async () => {
      // The target refused the first model without naming the one it holds:
      // the row waits for the lookup by its key made once the calls are
      // through, which the cancel before the second call never let come.
      deps.batchStrategy = {
        resolve: (_strategy, recordCount) => ({
          api: 'rest',
          batchSize: 1,
          batchCount: recordCount,
        }),
      };
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: '0jP000000000001', Name: 'One-time' },
        { Id: '0jP000000000002', Name: 'Monthly' },
      ]);
      const refusal =
        'DUPLICATE_VALUE: a product selling model already exists for this combination';
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objName, recs) => {
        executor.abort();
        return recs.map(() => ({ id: '', success: false, errors: [refusal] }));
      });
      const graph = makeGraph([makeNode('ProductSellingModel', { batchStrategy: 'rest' })]);

      const error = await executor.execute(graph, 'src', 'tgt', onProgress).catch((e) => e);

      expect(error).toBeInstanceOf(ForgeAbortedError);
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
      // Nothing is looked up in the target once the run is told to stop.
      expect(vi.mocked(deps.queryRecords).mock.calls.filter(([org]) => org === 'tgt')).toEqual([]);
      const partial = partialSummaryOf(error);
      expect(partial?.failedCount).toBe(1);
      expect(partial?.existingRecords).toEqual([
        { objectApiName: 'ProductSellingModel', linked: 0, unidentified: 1 },
      ]);
      expect(partial?.errors).toEqual([
        {
          objectApiName: 'ProductSellingModel',
          stage: 'insert',
          failedCount: 1,
          attemptedCount: 1,
          samples: [
            {
              recordSummary: 'Name=One-time',
              messages: [
                refusal,
                'The record the target holds under the same key was not looked up: ' +
                  'Forge execution was aborted by user request. No further batches will be processed.',
              ],
            },
          ],
        },
      ]);
    });
  });

  it('describes the target org while the source query is still running', async () => {
    // A full-table run writes each node as it reads it, so the target
    // describe is started alongside the query: one round-trip less of
    // waiting per object.
    const graph = makeGraph([makeNode('Case')]);
    let targetDescribedBeforeQueryReturned = false;
    vi.mocked(deps.queryRecords).mockImplementation(async () => {
      targetDescribedBeforeQueryReturned = vi
        .mocked(deps.describeFields)
        .mock.calls.some((c) => c[0] === 'tgt');
      return [{ Id: '500XX00000000001AAA', Name: 'X' }];
    });

    await executor.execute(graph, 'src', 'tgt', onProgress);

    expect(targetDescribedBeforeQueryReturned).toBe(true);
    expect(deps.insertRecords).toHaveBeenCalledTimes(1);
  });

  describe('record-scoped mode', () => {
    const ROOT_ID = '500XX00000000001AAA';

    it('should query the root with WHERE Id = ? when rootRecordId is provided', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, Subject: 'Test', AccountId: '001AAA' },
      ]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Subject', queryable: true, createable: true, isReference: false },
        {
          name: 'AccountId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Account'],
        },
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      expect(deps.queryRecords).toHaveBeenCalledWith(
        'src',
        `SELECT Id, Subject, AccountId FROM Case WHERE Id = '${ROOT_ID}'`,
        expect.any(Function),
      );
    });

    it('should skip nodes that are out of scope', async () => {
      const graph = makeGraph([makeNode('Case'), makeNode('Product2')], []);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID }]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      // Product2 has no path to Case via cache → should be skipped, not queried.
      expect(summary.skippedCount).toBeGreaterThanOrEqual(1);
      const product2Skipped = progressEvents.find(
        (e) => e.objectName === 'Product2' && e.status === 'skipped',
      );
      expect(product2Skipped?.message).toContain('out of scope');
    });

    it.each([false, true])(
      'counts an object no record of the clone reaches as skipped, never as an error (dry run: %s)',
      async (dryRun) => {
        // Nothing read points at a product and no product sits under anything
        // read: the clone holds none, and nothing is wrong. Listed among the
        // errors as 0 of 0, six such objects made up a real dry run's errors.
        const graph = makeGraph([makeNode('Case'), makeNode('Product2')], []);
        vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID }]);

        const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ROOT_ID,
          rootObjectApiName: 'Case',
          dryRun,
        });

        expect(summary.errors).toEqual([]);
        expect(summary.skippedCount).toBe(1);
      },
    );

    it('reads an ancestor whose ids only a descendant knows', async () => {
      // Entry is a parent of LineItem, so the execution order puts it before
      // the root's child — and at that point nothing has read a row that
      // points at it. Its turn comes again once LineItem has been read.
      const graph = makeGraph(
        [makeNode('Opportunity'), makeNode('Entry'), makeNode('LineItem')],
        [
          {
            sourceObject: 'Opportunity',
            targetObject: 'LineItem',
            relationshipName: 'LineItems',
            type: 'lookup',
          },
          {
            sourceObject: 'Entry',
            targetObject: 'LineItem',
            relationshipName: 'Entry',
            type: 'lookup',
          },
        ],
      );
      vi.mocked(deps.describeFields).mockImplementation(async (_org, objectApiName) => {
        if (objectApiName === 'LineItem') {
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            {
              name: 'OpportunityId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Opportunity'],
            },
            {
              name: 'EntryId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Entry'],
            },
          ];
        }
        return [{ name: 'Id', queryable: true, createable: false, isReference: false }];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_org, soql) => {
        if (soql.includes('FROM LineItem')) {
          return [
            { Id: '00kXX0000000001AAA', OpportunityId: ROOT_ID, EntryId: '01uXX0000000001AAA' },
          ];
        }
        if (soql.includes('FROM Entry')) return [{ Id: '01uXX0000000001AAA' }];
        return [{ Id: ROOT_ID }];
      });

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Opportunity',
      });

      // Reads of the source: the target is read too, for its dates of the run.
      const entryQueries = vi
        .mocked(deps.queryRecords)
        .mock.calls.filter(([org, soql]) => org === 'src' && soql.includes('FROM Entry'));
      expect(entryQueries).toHaveLength(1);
      expect(entryQueries[0][1]).toContain("'01uXX0000000001AAA'");
      const entrySkipped = progressEvents.find(
        (e) => e.objectName === 'Entry' && e.status === 'skipped',
      );
      expect(entrySkipped).toBeUndefined();
      expect(summary.errors.find((e) => e.objectApiName === 'Entry')).toBeUndefined();
    });

    it('should propagate FK values from root to seed parent cache for multi-hop scope', async () => {
      const graph = makeGraph(
        [makeNode('Case'), makeNode('Account')],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Case',
            relationshipName: 'Account',
            type: 'lookup',
          },
        ],
      );
      vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
        if (name === 'Case') {
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            {
              name: 'AccountId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Account'],
            },
          ];
        }
        return [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          { name: 'Name', queryable: true, createable: true, isReference: false },
        ];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
        if (soql.includes('FROM Case')) {
          return [{ Id: ROOT_ID, AccountId: '001AAA' }];
        }
        if (soql.includes('FROM Account')) {
          return [{ Id: '001AAA', Name: 'Acme' }];
        }
        return [];
      });

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      const accountCall = vi
        .mocked(deps.queryRecords)
        .mock.calls.find((c) => c[1].includes('FROM Account'));
      expect(accountCall).toBeDefined();
      expect(accountCall![1]).toContain("Id IN ('001AAA')");
    });

    it('clones a child scoped by more than 600 parent ids, reading it in chunks', async () => {
      // 1,300 Contacts under the root Account used to stop the run: their
      // Tasks needed one IN list longer than a query URI holds.
      const ACCOUNT_ID = '001XX00000000001AAA';
      const contactIds = Array.from(
        { length: 1300 },
        (_, i) => `003${String(i).padStart(15, '0')}`,
      );
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact'), makeNode('Task')],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
          {
            sourceObject: 'Contact',
            targetObject: 'Task',
            relationshipName: 'Tasks',
            type: 'lookup',
          },
        ],
      );
      const idField: FieldInfo = {
        name: 'Id',
        queryable: true,
        createable: false,
        isReference: false,
      };
      vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
        if (name === 'Contact') {
          return [
            idField,
            {
              name: 'AccountId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Account'],
            },
          ];
        }
        if (name === 'Task') {
          return [
            idField,
            { name: 'Subject', queryable: true, createable: true, isReference: false },
            {
              name: 'WhoId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Contact'],
            },
          ];
        }
        return [idField, { name: 'Name', queryable: true, createable: true, isReference: false }];
      });
      let taskChunk = 0;
      vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
        if (soql.includes('FROM Account')) return [{ Id: ACCOUNT_ID, Name: 'Acme' }];
        if (soql.includes('FROM Contact')) {
          return contactIds.map((Id) => ({ Id, AccountId: ACCOUNT_ID }));
        }
        taskChunk++;
        // The first Task matches Contacts from two chunks and comes back twice.
        return taskChunk === 1
          ? [{ Id: '00TXX0000000001AAA', Subject: 'Call', WhoId: contactIds[0] }]
          : [
              { Id: '00TXX0000000001AAA', Subject: 'Call', WhoId: contactIds[0] },
              { Id: `00TXX000000000${taskChunk}AAA`, Subject: 'Mail', WhoId: contactIds[1200] },
            ];
      });
      vi.mocked(deps.insertRecords).mockImplementation(async (_o, objectName, recs) =>
        recs.map((_, i) => ({ id: `${objectName}NEW${i}`, success: true, errors: [] })),
      );

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ACCOUNT_ID,
        rootObjectApiName: 'Account',
      });

      // Reads of the source: the target is read too, for its dates of the run.
      const taskQueries = vi
        .mocked(deps.queryRecords)
        .mock.calls.filter((c) => c[0] === 'src')
        .map((c) => c[1])
        .filter((soql) => soql.includes('FROM Task'));
      expect(taskQueries).toHaveLength(3);
      for (const soql of taskQueries) expect(encodeURIComponent(soql).length).toBeLessThan(16_000);
      expect(summary.errors.filter((e) => e.objectApiName === 'Task')).toEqual([]);
      const taskWrites = vi
        .mocked(deps.insertRecords)
        .mock.calls.filter((c) => c[1] === 'Task')
        .flatMap((c) => c[2]);
      expect(taskWrites.map((r) => r.Subject)).toEqual(['Call', 'Mail', 'Mail']);
    });

    it('does not describe the target org while it is still reading the source', async () => {
      // A scoped run reads every node before it writes any, so describing the
      // target alongside each query would fire the whole graph's describes at
      // an org that is not being written to yet. The describe moves to the
      // write pass, where it is needed.
      const graph = makeGraph([makeNode('Case')]);
      let targetDescribedDuringRead = false;
      vi.mocked(deps.queryRecords).mockImplementation(async (org) => {
        // The target is read once the run is written, for its dates of it.
        if (org !== 'src') return [];
        targetDescribedDuringRead = vi
          .mocked(deps.describeFields)
          .mock.calls.some((c) => c[0] === 'tgt');
        return [{ Id: ROOT_ID, Name: 'X' }];
      });

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      expect(targetDescribedDuringRead).toBe(false);
      // The describe still happens, and the record is still written.
      expect(vi.mocked(deps.describeFields).mock.calls.some((c) => c[0] === 'tgt')).toBe(true);
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
    });

    it('should bring the root to the front of topo order regardless of cycle bucketing', async () => {
      const graph = makeGraph(
        [makeNode('Case'), makeNode('Account')],
        // cycle: each references the other
        [
          {
            sourceObject: 'Account',
            targetObject: 'Case',
            relationshipName: 'Account',
            type: 'lookup',
          },
          {
            sourceObject: 'Case',
            targetObject: 'Account',
            relationshipName: 'Cases',
            type: 'lookup',
          },
        ],
      );
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID }]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      const queryCalls = vi.mocked(deps.queryRecords).mock.calls.map((c) => c[1]);
      const caseIndex = queryCalls.findIndex((s) => s.includes('FROM Case'));
      const accountIndex = queryCalls.findIndex((s) => s.includes('FROM Account'));
      expect(caseIndex).toBeGreaterThanOrEqual(0);
      expect(caseIndex).toBeLessThan(accountIndex >= 0 ? accountIndex : Infinity);
    });
  });

  describe('record-scoped mode, read from a fake source org', () => {
    const idField: FieldInfo = {
      name: 'Id',
      queryable: true,
      createable: false,
      isReference: false,
    };
    const text = (name: string): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: false,
    });
    const lookup = (name: string, target: string, required = false): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: [target],
      nillable: !required,
    });
    const edge = (sourceObject: string, targetObject: string): ForgeGraphEdge => ({
      sourceObject,
      targetObject,
      relationshipName: `${sourceObject}To${targetObject}`,
      type: 'lookup',
    });

    /**
     * A source org holding `tables`, and a target that names each record it
     * creates after the row's name: the contact named Key becomes
     * `Contact:Key`. What the target was sent is kept per object.
     */
    function fakeOrgs(tables: Record<string, FakeRow[]>, fields: Record<string, FieldInfo[]>) {
      const inserted: Record<string, Array<Record<string, unknown>>> = {};
      const updated: Array<{ object: string; rows: Array<Record<string, unknown>> }> = [];
      let unnamed = 0;
      const orgDeps: ForgeExecutorDeps = {
        describeFields: async (_org, object) => fields[object] ?? [idField],
        queryRecords: async (_org, soql) => selectRows(tables, soql),
        insertRecords: async (_org, object, rows) => {
          (inserted[object] ??= []).push(...rows);
          return rows.map((row) => ({
            id: `${object}:${String(row['Name'] ?? row['LastName'] ?? row['Subject'] ?? row['Description'] ?? ++unnamed)}`,
            success: true,
            errors: [],
          }));
        },
        updateRecords: async (_org, object, rows) => {
          updated.push({ object, rows });
          return rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] }));
        },
      };
      return { orgDeps, inserted, updated };
    }

    /** The ids of the rows each object's reads returned, whatever the statement. */
    function recordReads(orgDeps: ForgeExecutorDeps): Record<string, Set<string>> {
      const read: Record<string, Set<string>> = {};
      const query = orgDeps.queryRecords;
      orgDeps.queryRecords = async (org, soql, onTruncated) => {
        const rows = await query(org, soql, onTruncated);
        const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
        for (const row of rows) (read[object] ??= new Set()).add(String(row['Id']));
        return rows;
      };
      return read;
    }

    const ACCOUNT = '001000000000001AAA';
    const KEY_CONTACT = '003000000000001AAA';
    const OTHER_CONTACT = '003000000000002AAA';
    const ELSEWHERE_ACCOUNT = '001000000000009AAA';
    const ELSEWHERE_CONTACT = '003000000000009AAA';

    /** A batch strategy that writes one record per call, so a node takes several. */
    const oneRecordPerCall: NonNullable<ForgeExecutorDeps['batchStrategy']> = {
      resolve: (_strategy, recordCount) => ({
        api: 'rest',
        batchSize: 1,
        batchCount: recordCount,
      }),
    };

    it('counts the direct relation the platform wrote with a contact the run created as going with it, never as kept, and says it written by the platform', async () => {
      // Linked, it read as a record a removal of the run's records keeps: the
      // platform deletes it with its contact.
      const RELATION = '07k000000000001AAA';
      const { orgDeps, inserted } = fakeOrgs(
        {
          Account: [{ Id: ACCOUNT, Name: 'Root' }],
          Contact: [{ Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT }],
          AccountContactRelation: [{ Id: RELATION, AccountId: ACCOUNT, ContactId: KEY_CONTACT }],
        },
        {
          Account: [idField, text('Name')],
          Contact: [idField, text('LastName'), lookup('AccountId', 'Account')],
          AccountContactRelation: [
            idField,
            lookup('AccountId', 'Account', true),
            lookup('ContactId', 'Contact', true),
          ],
        },
      );
      const read = orgDeps.queryRecords;
      orgDeps.queryRecords = async (org, soql, onTruncated) =>
        org === 'tgt' && soql.includes('IsDirect = true')
          ? [{ Id: '07kTARGET00000001A', AccountId: 'Account:Root', ContactId: 'Contact:Key' }]
          : read(org, soql, onTruncated);
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact'), makeNode('AccountContactRelation')],
        [
          edge('Account', 'Contact'),
          edge('Account', 'AccountContactRelation'),
          edge('Contact', 'AccountContactRelation'),
        ],
      );

      const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ACCOUNT,
        rootObjectApiName: 'Account',
      });

      expect(inserted['AccountContactRelation'] ?? []).toEqual([]);
      expect(summary.existingSourceIds).toContain(RELATION);
      expect(summary.withTheirRecordSourceIds).toEqual([RELATION]);
      // Its line, its summary and the results' list of what the target held
      // said it "linked to records already in the target": the target had
      // none before the run.
      expect(
        progressEvents.filter((e) => e.objectName === 'AccountContactRelation').pop(),
      ).toMatchObject({
        status: 'done',
        message:
          'Completed AccountContactRelation: 0 succeeded, 1 written by the platform with their contact, 0 failed',
      });
      expect(summary.writtenByThePlatform).toEqual([
        { objectApiName: 'AccountContactRelation', rows: 1 },
      ]);
      expect(summary.existingRecords).toEqual([]);
    });

    it('fills in a renamed lookup in the second pass under the name the target has', async () => {
      // Owed under the source's name, the update named a field the target has
      // not, or gives to another one: the lookup stayed empty.
      const { orgDeps, inserted, updated } = fakeOrgs(
        {
          Account: [{ Id: ACCOUNT, Name: 'Root', Key_Contact__c: KEY_CONTACT }],
          Contact: [{ Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT }],
        },
        {
          Account: [
            idField,
            text('Name'),
            lookup('Key_Contact__c', 'Contact'),
            lookup('Main_Contact__c', 'Contact'),
          ],
          Contact: [idField, text('LastName'), lookup('AccountId', 'Account', true)],
        },
      );
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact')],
        [edge('Contact', 'Account'), edge('Account', 'Contact')],
      );

      const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ACCOUNT,
        rootObjectApiName: 'Account',
        fieldMappings: { Account: { Key_Contact__c: 'Main_Contact__c' } },
      });

      // Emptied for the second pass, it goes under neither name at insert.
      expect(inserted['Account']).toEqual([{ Name: 'Root' }]);
      expect(updated).toEqual([
        { object: 'Account', rows: [{ Id: 'Account:Root', Main_Contact__c: 'Contact:Key' }] },
      ]);
      expect(summary.errors).toEqual([]);
    });

    describe('an object several edges of the graph reach', () => {
      it('clones every contact of the root account, the key contact once, when the account names one', async () => {
        // Account carries a lookup to Contact, so Contact is a child of the root
        // account and a parent of it at once: a cycle. Run against a sandbox,
        // the clone took the contact the account named and dropped its sibling,
        // with no error — the rows the account pointed at were all Contact was
        // read for, and the relations followed the contacts that were read.
        const { orgDeps, inserted, updated } = fakeOrgs(
          {
            Account: [{ Id: ACCOUNT, Name: 'Root', Key_Contact__c: KEY_CONTACT }],
            Contact: [
              { Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT },
              { Id: OTHER_CONTACT, LastName: 'Other', AccountId: ACCOUNT },
              { Id: ELSEWHERE_CONTACT, LastName: 'Elsewhere', AccountId: ELSEWHERE_ACCOUNT },
            ],
            AccountContactRelation: [
              { Id: '07k000000000001AAA', AccountId: ACCOUNT, ContactId: KEY_CONTACT },
              { Id: '07k000000000002AAA', AccountId: ACCOUNT, ContactId: OTHER_CONTACT },
              {
                Id: '07k000000000009AAA',
                AccountId: ELSEWHERE_ACCOUNT,
                ContactId: ELSEWHERE_CONTACT,
              },
            ],
          },
          {
            Account: [idField, text('Name'), lookup('Key_Contact__c', 'Contact')],
            Contact: [idField, text('LastName'), lookup('AccountId', 'Account')],
            AccountContactRelation: [
              idField,
              lookup('AccountId', 'Account', true),
              lookup('ContactId', 'Contact', true),
            ],
          },
        );
        // The graph discovery builds around an account at depth "direct".
        const graph = makeGraph(
          [makeNode('Account'), makeNode('Contact'), makeNode('AccountContactRelation')],
          [
            edge('Contact', 'Account'),
            edge('Account', 'AccountContactRelation'),
            edge('Account', 'Contact'),
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        expect(inserted['Contact'].map((r) => r['LastName'])).toEqual(['Key', 'Other']);
        expect(inserted['AccountContactRelation'].map((r) => r['ContactId'])).toEqual([
          'Contact:Key',
          'Contact:Other',
        ]);
        // The lookup that closes the cycle is written once its contact exists.
        expect(updated).toEqual([
          { object: 'Account', rows: [{ Id: 'Account:Root', Key_Contact__c: 'Contact:Key' }] },
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('reads the contact a root case names and the other contacts of the account it names', async () => {
        // No cycle: Contact is a parent of the root case and a child of the
        // case's account, two edges into the same object.
        const CASE = '500000000000001AAA';
        const CALLER = '003000000000003AAA';
        const { orgDeps, inserted } = fakeOrgs(
          {
            Case: [{ Id: CASE, Subject: 'Root', AccountId: ACCOUNT, ContactId: CALLER }],
            Account: [{ Id: ACCOUNT, Name: 'Customer' }],
            Contact: [
              { Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT },
              { Id: OTHER_CONTACT, LastName: 'Other', AccountId: ACCOUNT },
              { Id: CALLER, LastName: 'Caller', AccountId: ELSEWHERE_ACCOUNT },
              { Id: ELSEWHERE_CONTACT, LastName: 'Elsewhere', AccountId: ELSEWHERE_ACCOUNT },
            ],
          },
          {
            Case: [
              idField,
              text('Subject'),
              lookup('AccountId', 'Account'),
              lookup('ContactId', 'Contact'),
            ],
            Account: [idField, text('Name')],
            Contact: [idField, text('LastName'), lookup('AccountId', 'Account')],
          },
        );
        const graph = makeGraph(
          [makeNode('Case'), makeNode('Account'), makeNode('Contact')],
          [edge('Account', 'Case'), edge('Contact', 'Case'), edge('Account', 'Contact')],
        );

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: CASE,
          rootObjectApiName: 'Case',
        });

        expect(inserted['Contact'].map((r) => r['LastName'])).toEqual(['Caller', 'Key', 'Other']);
      });

      it("leaves out the root account's parent and its contacts, which only a self-lookup names", async () => {
        // Discovery keeps no edge from an object to itself, so the account that
        // `ParentId` names is never read. Counted in scope all the same, it
        // would bring every contact under it, written with an account nothing
        // created.
        const PARENT_ACCOUNT = '001000000000002AAA';
        const { orgDeps, inserted, updated } = fakeOrgs(
          {
            Account: [
              { Id: ACCOUNT, Name: 'Root', ParentId: PARENT_ACCOUNT, Key_Contact__c: KEY_CONTACT },
              { Id: PARENT_ACCOUNT, Name: 'Group', ParentId: null, Key_Contact__c: null },
            ],
            Contact: [
              { Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT, ReportsToId: null },
              {
                Id: OTHER_CONTACT,
                LastName: 'Other',
                AccountId: ACCOUNT,
                ReportsToId: KEY_CONTACT,
              },
              {
                Id: '003000000000008AAA',
                LastName: 'Head office',
                AccountId: PARENT_ACCOUNT,
                ReportsToId: null,
              },
            ],
          },
          {
            Account: [
              idField,
              text('Name'),
              lookup('ParentId', 'Account'),
              lookup('Key_Contact__c', 'Contact'),
            ],
            Contact: [
              idField,
              text('LastName'),
              lookup('AccountId', 'Account'),
              lookup('ReportsToId', 'Contact'),
            ],
          },
        );
        const graph = makeGraph(
          [makeNode('Account'), makeNode('Contact')],
          [edge('Contact', 'Account'), edge('Account', 'Contact')],
        );

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        expect(inserted['Account'].map((r) => r['Name'])).toEqual(['Root']);
        expect(inserted['Contact'].map((r) => r['LastName'])).toEqual(['Key', 'Other']);
        // The contacts' own self-lookup is written once both of them exist.
        expect(updated).toContainEqual({
          object: 'Contact',
          rows: [{ Id: 'Contact:Other', ReportsToId: 'Contact:Key' }],
        });
      });

      it('reads a contact that either of two account lookups names once, with the account’s others', async () => {
        const BILLING_CONTACT = '003000000000003AAA';
        const { orgDeps, inserted } = fakeOrgs(
          {
            Account: [
              {
                Id: ACCOUNT,
                Name: 'Root',
                Key_Contact__c: KEY_CONTACT,
                Billing_Contact__c: BILLING_CONTACT,
              },
            ],
            Contact: [
              { Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT },
              { Id: OTHER_CONTACT, LastName: 'Other', AccountId: ACCOUNT },
              { Id: BILLING_CONTACT, LastName: 'Billing', AccountId: ELSEWHERE_ACCOUNT },
              { Id: ELSEWHERE_CONTACT, LastName: 'Elsewhere', AccountId: ELSEWHERE_ACCOUNT },
            ],
          },
          {
            Account: [
              idField,
              text('Name'),
              lookup('Key_Contact__c', 'Contact'),
              lookup('Billing_Contact__c', 'Contact'),
            ],
            Contact: [idField, text('LastName'), lookup('AccountId', 'Account')],
          },
        );
        const graph = makeGraph(
          [makeNode('Account'), makeNode('Contact')],
          [edge('Contact', 'Account'), edge('Account', 'Contact')],
        );

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        expect(inserted['Contact'].map((r) => r['LastName']).sort()).toEqual([
          'Billing',
          'Key',
          'Other',
        ]);
      });

      it('reads a contact through either of its two lookups to the root account', async () => {
        const MOVED_CONTACT = '003000000000004AAA';
        const { orgDeps, inserted } = fakeOrgs(
          {
            Account: [{ Id: ACCOUNT, Name: 'Root', Key_Contact__c: KEY_CONTACT }],
            Contact: [
              { Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT, Previous_Account__c: null },
              {
                Id: MOVED_CONTACT,
                LastName: 'Moved',
                AccountId: ELSEWHERE_ACCOUNT,
                Previous_Account__c: ACCOUNT,
              },
              {
                Id: ELSEWHERE_CONTACT,
                LastName: 'Elsewhere',
                AccountId: ELSEWHERE_ACCOUNT,
                Previous_Account__c: null,
              },
            ],
          },
          {
            Account: [idField, text('Name'), lookup('Key_Contact__c', 'Contact')],
            Contact: [
              idField,
              text('LastName'),
              lookup('AccountId', 'Account'),
              lookup('Previous_Account__c', 'Account'),
            ],
          },
        );
        const graph = makeGraph(
          [makeNode('Account'), makeNode('Contact')],
          [edge('Contact', 'Account'), edge('Account', 'Contact')],
        );

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        expect(inserted['Contact'].map((r) => r['LastName'])).toEqual(['Key', 'Moved']);
      });
    });

    it('clones the relations of an account with 1,300 contacts, each holding both its parents', async () => {
      // A relation needs its account and its contact, both required: the read
      // held it to the 1,300 contacts in scope with one list in every
      // statement, longer than a query URI holds, and threw before reading any.
      const contacts = Array.from({ length: 1300 }, (_, i) => `003${String(i).padStart(15, '0')}`);
      const { orgDeps, inserted } = fakeOrgs(
        {
          Account: [{ Id: ACCOUNT, Name: 'Acme' }],
          Contact: contacts.map((Id, i) => ({ Id, LastName: `C${i}`, AccountId: ACCOUNT })),
          AccountContactRelation: [
            ...contacts.map((ContactId, i) => ({
              Id: `07k${String(i).padStart(15, '0')}`,
              Roles: `R${i}`,
              AccountId: ACCOUNT,
              ContactId,
            })),
            // A relation of the account's first contact to another account.
            {
              Id: '07k999999999999999',
              Roles: 'Elsewhere',
              AccountId: ELSEWHERE_ACCOUNT,
              ContactId: contacts[0],
            },
          ],
        },
        {
          Account: [idField, text('Name')],
          Contact: [idField, text('LastName'), lookup('AccountId', 'Account')],
          AccountContactRelation: [
            idField,
            text('Roles'),
            lookup('AccountId', 'Account', true),
            lookup('ContactId', 'Contact', true),
          ],
        },
      );
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact'), makeNode('AccountContactRelation')],
        [
          edge('Account', 'Contact'),
          { ...edge('Account', 'AccountContactRelation'), required: true },
          { ...edge('Contact', 'AccountContactRelation'), required: true },
        ],
      );

      const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ACCOUNT,
        rootObjectApiName: 'Account',
      });

      expect(summary.errors).toEqual([]);
      expect(inserted['AccountContactRelation']).toHaveLength(1300);
      expect(inserted['AccountContactRelation'].some((r) => r['Roles'] === 'Elsewhere')).toBe(
        false,
      );
    });

    it('keeps what a node wrote before one of its calls threw, and fills in the lookups those rows owe', async () => {
      // Thrown out of the node, the error made it fail whole: the contacts the
      // calls before had written were counted among the failed, their case
      // was skipped for want of them, and the lookup the first owed its case
      // never reached pass 2.
      const CASE = '500000000000001AAA';
      const { orgDeps, updated } = fakeOrgs(
        {
          Account: [{ Id: ACCOUNT, Name: 'Acme' }],
          Contact: [
            { Id: KEY_CONTACT, LastName: 'First', AccountId: ACCOUNT, Last_Case__c: CASE },
            { Id: OTHER_CONTACT, LastName: 'Second', AccountId: ACCOUNT, Last_Case__c: null },
            { Id: '003000000000003AAA', LastName: 'Third', AccountId: ACCOUNT, Last_Case__c: null },
          ],
          Case: [{ Id: CASE, Subject: 'Help', ContactId: KEY_CONTACT }],
        },
        {
          Account: [idField, text('Name')],
          Contact: [
            idField,
            text('LastName'),
            lookup('AccountId', 'Account', true),
            lookup('Last_Case__c', 'Case'),
          ],
          Case: [idField, text('Subject'), lookup('ContactId', 'Contact', true)],
        },
      );
      orgDeps.batchStrategy = oneRecordPerCall;
      const insert = orgDeps.insertRecords;
      orgDeps.insertRecords = async (org, object, rows) => {
        if (rows.some((row) => row['LastName'] === 'Third')) throw new Error('ECONNRESET');
        return insert(org, object, rows);
      };
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact'), makeNode('Case')],
        [
          { ...edge('Account', 'Contact'), required: true },
          { ...edge('Contact', 'Case'), required: true },
          edge('Case', 'Contact'),
        ],
      );

      const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ACCOUNT,
        rootObjectApiName: 'Account',
      });

      expect(summary.successCount).toBe(4);
      expect(summary.failedCount).toBe(1);
      expect(summary.errors).toEqual([
        {
          objectApiName: 'Contact',
          stage: 'insert',
          failedCount: 1,
          attemptedCount: 3,
          // Reset once the request was out: the target may hold the contact,
          // which the run never sends again, and its removal cannot reach.
          samples: [
            {
              recordSummary: 'Contact batch 3/3: 1 record may have been written',
              messages: [
                'ECONNRESET',
                'The call was sent and its answer never came back: the target may hold any of ' +
                  'these records, and which of them is unknown. Counted as failed and never sent ' +
                  'again, they are not among the records the run created, which its removal ' +
                  'deletes.',
              ],
            },
          ],
        },
      ]);
      expect(updated).toEqual([
        { object: 'Contact', rows: [{ Id: 'Contact:First', Last_Case__c: 'Case:Help' }] },
      ]);
    });

    describe("an opportunity product's schedules discovery never reached", () => {
      const OPPORTUNITY = '006000000000001AAA';
      const OTHER_OPPORTUNITY = '006000000000002AAA';
      const LINE = '00k000000000001AAA';
      const OTHER_LINE = '00k000000000002AAA';
      const SCHEDULES = ['00o000000000001AAA', '00o000000000002AAA', '00o000000000003AAA'];

      /**
       * The graph the default cap left around an opportunity: its product
       * line and none of the line's schedules, which the source holds — and
       * a schedule of another opportunity's line, out of the clone's scope.
       */
      function capped() {
        const orgs = fakeOrgs(
          {
            Opportunity: [
              { Id: OPPORTUNITY, Name: 'Deal' },
              { Id: OTHER_OPPORTUNITY, Name: 'Other deal' },
            ],
            OpportunityLineItem: [
              { Id: LINE, Name: 'Line', OpportunityId: OPPORTUNITY },
              { Id: OTHER_LINE, Name: 'Other line', OpportunityId: OTHER_OPPORTUNITY },
            ],
            OpportunityLineItemSchedule: [
              { Id: SCHEDULES[0], Description: 'November', OpportunityLineItemId: LINE },
              { Id: SCHEDULES[1], Description: 'December', OpportunityLineItemId: LINE },
              { Id: SCHEDULES[2], Description: 'Elsewhere', OpportunityLineItemId: OTHER_LINE },
            ],
          },
          {
            Opportunity: [idField, text('Name')],
            OpportunityLineItem: [
              idField,
              text('Name'),
              lookup('OpportunityId', 'Opportunity', true),
            ],
            OpportunityLineItemSchedule: [
              idField,
              text('Description'),
              lookup('OpportunityLineItemId', 'OpportunityLineItem', true),
            ],
          },
        );
        const graph = makeGraph(
          [makeNode('Opportunity'), makeNode('OpportunityLineItem')],
          [{ ...edge('Opportunity', 'OpportunityLineItem'), required: true }],
        );
        return { ...orgs, graph };
      }
      const rooted = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

      it('clones the schedules of the lines it clones, whatever the cap, and no others', async () => {
        // Run for real at the default cap, an opportunity with revenue
        // schedules was cloned with its line and without them, said only by
        // TRUNCATED.
        const { orgDeps, inserted, graph } = capped();

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph,
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(inserted['OpportunityLineItemSchedule']).toEqual([
          { Description: 'November', OpportunityLineItemId: 'OpportunityLineItem:Line' },
          { Description: 'December', OpportunityLineItemId: 'OpportunityLineItem:Line' },
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('says in a dry run the schedules a real run writes', async () => {
        const { orgDeps, inserted, graph } = capped();

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          ...rooted,
          dryRun: true,
        });

        expect(inserted).toEqual({});
        expect(progressEvents.map((e) => e.message)).toContain(
          '[dry-run] OpportunityLineItemSchedule: 2 record(s) would be inserted',
        );
      });

      it('reads none of them when the user excluded them by name, or the graph leaves them out', async () => {
        const excluded = capped();
        const readExcluded = recordReads(excluded.orgDeps);
        await new ForgeExecutor(excluded.orgDeps).execute(
          excluded.graph,
          'src',
          'tgt',
          onProgress,
          { ...rooted, excludedObjects: ['OpportunityLineItemSchedule'] },
        );

        const unchecked = capped();
        const readUnchecked = recordReads(unchecked.orgDeps);
        await new ForgeExecutor(unchecked.orgDeps).execute(
          {
            ...unchecked.graph,
            nodes: [
              ...unchecked.graph.nodes,
              makeNode('OpportunityLineItemSchedule', { included: false }),
            ],
          },
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(readExcluded['OpportunityLineItemSchedule']).toBeUndefined();
        expect(excluded.inserted['OpportunityLineItemSchedule']).toBeUndefined();
        expect(readUnchecked['OpportunityLineItemSchedule']).toBeUndefined();
        expect(unchecked.inserted['OpportunityLineItemSchedule']).toBeUndefined();
      });

      it.each([{ dryRun: true }, { dryRun: false }])(
        'names what else goes with the lines the graph stopped at, which it does not write: $dryRun',
        async ({ dryRun }) => {
          // A discount of the org's own, deleted with its line: one level
          // deep, such a clone ended `success` without a word of them.
          const { orgDeps, inserted, graph } = capped();
          const discounts = [
            { Id: 'a00000000000001AAA', Line__c: LINE },
            { Id: 'a00000000000002AAA', Line__c: OTHER_LINE },
          ];
          orgDeps.countRecords = async (_org, soql) =>
            selectRows({ Discount__c: discounts }, soql).length;
          orgDeps.childrenOf = async (_org, object) =>
            object === 'OpportunityLineItem'
              ? ['Discount__c', 'OpportunityLineItemSchedule'].map((childSObject) => ({
                  childSObject,
                  field: childSObject === 'Discount__c' ? 'Line__c' : 'OpportunityLineItemId',
                  relationshipName: '',
                  isCascadeDelete: true,
                }))
              : [];

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { ...rooted, dryRun },
          );

          expect(inserted['Discount__c']).toBeUndefined();
          expect(summary.failedCount).toBe(0);
          expect(summary.errors).toEqual([
            {
              objectApiName: 'Discount__c',
              stage: 'scope',
              failedCount: 0,
              attemptedCount: 0,
              samples: [
                {
                  recordSummary: 'Discount__c: 1 left out, past the graph',
                  messages: [
                    '1 Discount__c record of the OpportunityLineItem records cloned was left ' +
                      'out: the graph of this clone stops before Discount__c. A clone 1 level ' +
                      'deep brings it.',
                  ],
                },
              ],
            },
          ]);
        },
      );

      it('adds none to a run of whole tables, which clones the tables it names', async () => {
        const { orgDeps, inserted, graph } = capped();
        // A table read whole, as such a run reads it: every row, the fields asked.
        const every = [OPPORTUNITY, OTHER_OPPORTUNITY, LINE, OTHER_LINE, ...SCHEDULES];
        const query = orgDeps.queryRecords;
        orgDeps.queryRecords = async (org, soql, onTruncated) =>
          query(
            org,
            / FROM \w+$/.test(soql)
              ? `${soql} WHERE Id IN (${every.map((id) => `'${id}'`).join(', ')})`
              : soql,
            onTruncated,
          );
        const read = recordReads(orgDeps);

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress);

        expect(Object.keys(read).sort()).toEqual(['Opportunity', 'OpportunityLineItem']);
        expect(read['OpportunityLineItemSchedule']).toBeUndefined();
        expect(inserted['OpportunityLineItemSchedule']).toBeUndefined();
      });
    });

    describe('an order past Draft', () => {
      const ORDER = '801000000000001AAA';
      const SECOND_ORDER = '801000000000002AAA';
      const ITEM = '802000000000001AAA';
      /** What a run that stopped says of each record it left a draft. */
      const LEFT_A_DRAFT =
        'The run stopped before giving it this status back: it stays a draft. The run that takes ' +
        'this one up, or a retry, gives it back; so does setting its Status to Live in the target, ' +
        'once its OrderItem records are in.';

      /**
       * An account with one activated order and its item, and a target that
       * refuses what the platform refuses: an order born past Draft — "for a
       * new or cloned order, choose Draft" — and an item under an order that
       * is not a draft.
       *
       * @param rows - Rows the source holds in place of, or besides, these.
       * @param orderFields - Fields of the order besides its name, account and status.
       * @param fields - Fields of the other objects the source holds.
       */
      function activatedOrder(
        rows: Record<string, FakeRow[]> = {},
        orderFields: FieldInfo[] = [],
        fields: Record<string, FieldInfo[]> = {},
      ) {
        const orgs = fakeOrgs(
          {
            Account: [{ Id: ACCOUNT, Name: 'Acme' }],
            Order: [{ Id: ORDER, Name: 'First', AccountId: ACCOUNT, Status: 'Live' }],
            OrderItem: [{ Id: ITEM, Description: 'Item', OrderId: ORDER }],
            ...rows,
          },
          {
            Account: [idField, text('Name')],
            Order: [
              idField,
              text('Name'),
              lookup('AccountId', 'Account', true),
              text('Status'),
              ...orderFields,
            ],
            OrderItem: [idField, text('Description'), lookup('OrderId', 'Order', true)],
            ...fields,
          },
        );
        const { orgDeps } = orgs;
        const query = orgDeps.queryRecords;
        orgDeps.queryRecords = async (org, soql, onTruncated) =>
          soql === 'SELECT ApiName, StatusCode FROM OrderStatus'
            ? [
                { ApiName: 'Open', StatusCode: 'Draft' },
                { ApiName: 'Live', StatusCode: 'Activated' },
              ]
            : query(org, soql, onTruncated);
        const statusOf = new Map<unknown, unknown>();
        const insert = orgDeps.insertRecords;
        orgDeps.insertRecords = async (org, object, rows) => {
          if (object === 'Order' && rows.some((r) => r['Status'] !== 'Open')) {
            return rows.map(() => ({
              id: '',
              success: false,
              errors: ['FAILED_ACTIVATION: for a new or cloned order, choose Draft'],
            }));
          }
          if (object === 'OrderItem' && rows.some((r) => statusOf.get(r['OrderId']) !== 'Open')) {
            return rows.map(() => ({
              id: '',
              success: false,
              errors: ['FIELD_INTEGRITY_EXCEPTION: unable to modify activated order'],
            }));
          }
          const results = await insert(org, object, rows);
          if (object === 'Order') rows.forEach((r, i) => statusOf.set(results[i].id, r['Status']));
          return results;
        };
        const graph = makeGraph(
          [makeNode('Account'), makeNode('Order'), makeNode('OrderItem')],
          [
            { ...edge('Account', 'Order'), required: true },
            { ...edge('Order', 'OrderItem'), required: true },
          ],
        );
        return { ...orgs, graph };
      }

      it('writes an activated order as a draft, its item under it, then activates it again', async () => {
        const { orgDeps, inserted, updated, graph } = activatedOrder();

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        expect(inserted['Order']).toEqual([
          { Name: 'First', AccountId: 'Account:Acme', Status: 'Open' },
        ]);
        expect(inserted['OrderItem']).toEqual([{ Description: 'Item', OrderId: 'Order:First' }]);
        expect(updated).toEqual([
          { object: 'Order', rows: [{ Id: 'Order:First', Status: 'Live' }] },
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('says which order the target would not take back past Draft, and leaves it a draft', async () => {
        const { orgDeps, inserted, graph } = activatedOrder();
        orgDeps.updateRecords = async (_org, _object, rows) =>
          rows.map((row) => ({
            id: String(row['Id']),
            success: false,
            errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: an order needs a billing address'],
          }));

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        expect(inserted['OrderItem']).toHaveLength(1);
        expect(summary.errors).toEqual([
          {
            objectApiName: 'Order',
            stage: 'insert',
            failedCount: 1,
            attemptedCount: 1,
            leftDraft: true,
            samples: [
              {
                recordSummary: 'Order Order:First Status=Live',
                messages: [
                  'FIELD_CUSTOM_VALIDATION_EXCEPTION: an order needs a billing address',
                  expect.stringContaining('so does setting its Status to Live in the target.'),
                ],
              },
            ],
          },
        ]);
      });

      it('gives an order an upsert wrote over through its external id its status back', async () => {
        // Only the target decides whether an upsert creates or writes over, so
        // the order it matched went over as a draft like any other. Left out of
        // the restore as a record the target already held, an order activated
        // there was turned back into a draft by the run, and nothing said so.
        const { orgDeps, inserted, updated, graph } = activatedOrder(
          {
            Order: [
              {
                Id: ORDER,
                Name: 'First',
                AccountId: ACCOUNT,
                Status: 'Live',
                Ext__c: 'order-first',
              },
            ],
          },
          [{ ...text('Ext__c'), externalId: true }],
        );
        const insert = orgDeps.insertRecords;
        orgDeps.upsertRecords = async (org, object, _field, rows) =>
          (await insert(org, object, rows)).map((result) => ({ ...result, created: false }));

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
          upsertMode: 'auto',
        });

        expect(inserted['Order']).toEqual([
          { Name: 'First', AccountId: 'Account:Acme', Status: 'Open', Ext__c: 'order-first' },
        ]);
        expect(summary.updatedCount).toBe(1);
        expect(updated).toEqual([
          { object: 'Order', rows: [{ Id: 'Order:First', Status: 'Live' }] },
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('gives an order written before a later call of its node threw its status back', async () => {
        // The statuses owed were only noted once every call of the node had
        // answered: a call that threw took the node down before that, and the
        // orders the calls before it had written stayed drafts, unreported.
        const { orgDeps, updated, graph } = activatedOrder({
          Order: [
            { Id: ORDER, Name: 'First', AccountId: ACCOUNT, Status: 'Live' },
            { Id: SECOND_ORDER, Name: 'Second', AccountId: ACCOUNT, Status: 'Live' },
          ],
        });
        orgDeps.batchStrategy = oneRecordPerCall;
        const insert = orgDeps.insertRecords;
        orgDeps.insertRecords = async (org, object, rows) => {
          if (rows.some((row) => row['Name'] === 'Second')) throw new Error('ECONNRESET');
          return insert(org, object, rows);
        };

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        // One order of two written is a node half written, not a failed one:
        // the item of the order written goes in under it, still a draft.
        expect(summary.createdByObject).toEqual([
          { objectApiName: 'Account', sourceIds: [ACCOUNT] },
          { objectApiName: 'Order', sourceIds: [ORDER] },
          { objectApiName: 'OrderItem', sourceIds: [ITEM] },
        ]);
        expect(updated).toEqual([
          { object: 'Order', rows: [{ Id: 'Order:First', Status: 'Live' }] },
        ]);
      });

      it('says which orders a run cancelled while writing their items left as drafts, and writes nothing more', async () => {
        const { orgDeps, inserted, updated, graph } = activatedOrder({
          OrderItem: [
            { Id: ITEM, Description: 'Item', OrderId: ORDER },
            { Id: '802000000000002AAA', Description: 'Other item', OrderId: ORDER },
          ],
        });
        orgDeps.batchStrategy = oneRecordPerCall;
        const executor = new ForgeExecutor(orgDeps);
        const insert = orgDeps.insertRecords;
        orgDeps.insertRecords = async (org, object, rows) => {
          // Cancelled while the first item is written: the second never is.
          if (object === 'OrderItem') executor.abort();
          return insert(org, object, rows);
        };

        const error = await executor
          .execute(graph, 'src', 'tgt', onProgress, {
            rootRecordId: ACCOUNT,
            rootObjectApiName: 'Account',
          })
          .catch((err: unknown) => err);

        expect(error).toBeInstanceOf(ForgeAbortedError);
        expect(inserted['OrderItem']).toEqual([{ Description: 'Item', OrderId: 'Order:First' }]);
        // A cancel writes nothing more: the order stays the draft it went in as.
        expect(updated).toEqual([]);
        expect(partialSummaryOf(error)?.errors).toEqual([
          {
            objectApiName: 'Order',
            stage: 'insert',
            failedCount: 1,
            attemptedCount: 1,
            leftDraft: true,
            samples: [{ recordSummary: 'Order Order:First Status=Live', messages: [LEFT_A_DRAFT] }],
          },
        ]);
      });

      it('says which orders a run cancelled while copying their files left as drafts', async () => {
        // The files go after the records and before the statuses, and their
        // copy stops on a cancel before each file.
        const { orgDeps, updated, graph } = activatedOrder();
        const query = orgDeps.queryRecords;
        orgDeps.queryRecords = async (org, soql, onTruncated) =>
          org === 'src' && soql.includes(' FROM Attachment ')
            ? ['00P000000000001AAA', '00P000000000002AAA'].map((Id, i) => ({
                Id,
                ParentId: ORDER,
                Name: `note${i + 1}.txt`,
                ContentType: 'text/plain',
                BodyLength: 3,
                IsPrivate: false,
              }))
            : query(org, soql, onTruncated);
        const executor = new ForgeExecutor(orgDeps);
        orgDeps.readFileBody = async () => Buffer.from('abc').toString('base64');
        orgDeps.insertFile = async () => {
          // Cancelled while the first file is written: the second never is.
          executor.abort();
          return { id: '00P000000000501AAA', success: true, errors: [] };
        };
        orgDeps.remainingFileStorageMB = async () => 100;

        const error = await executor
          .execute(graph, 'src', 'tgt', onProgress, {
            rootRecordId: ACCOUNT,
            rootObjectApiName: 'Account',
            files: { maxFileBytes: 1_000 },
          })
          .catch((err: unknown) => err);

        expect(error).toBeInstanceOf(ForgeAbortedError);
        expect(partialSummaryOf(error)?.files?.objects).toEqual([
          { objectApiName: 'Attachment', planned: 2, plannedBytes: 6, copied: 1, failed: 0 },
        ]);
        expect(updated).toEqual([]);
        expect(partialSummaryOf(error)?.errors).toEqual([
          {
            objectApiName: 'Order',
            stage: 'insert',
            failedCount: 1,
            attemptedCount: 1,
            leftDraft: true,
            samples: [{ recordSummary: 'Order Order:First Status=Live', messages: [LEFT_A_DRAFT] }],
          },
        ]);
      });

      describe('whose items discovery never reached', () => {
        const DRAFT_ORDER = '801000000000003AAA';
        const DRAFT_ITEM = '802000000000003AAA';
        /** What the target answers an order activated with nothing on it. */
        const NO_PRODUCT = 'FAILED_ACTIVATION: an order must include at least one product';

        /**
         * The graph the default cap left around an account: its orders and
         * none of their items. The source holds an activated order with an
         * item and a draft with another, and the target activates no order
         * without an item on it, as the platform does not.
         */
        function capped({
          firstStatus = 'Live',
          graphNodes = [],
        }: { firstStatus?: string; graphNodes?: ForgeGraphNode[] } = {}) {
          const run = activatedOrder({
            Order: [
              { Id: ORDER, Name: 'First', AccountId: ACCOUNT, Status: firstStatus },
              { Id: DRAFT_ORDER, Name: 'Pending', AccountId: ACCOUNT, Status: 'Open' },
            ],
            OrderItem: [
              { Id: ITEM, Description: 'Item', OrderId: ORDER },
              { Id: DRAFT_ITEM, Description: 'Pending item', OrderId: DRAFT_ORDER },
            ],
          });
          const { orgDeps, inserted } = run;
          const update = orgDeps.updateRecords;
          if (!update) throw new Error('the fake org updates');
          orgDeps.updateRecords = async (org, object, rows) =>
            (await update(org, object, rows)).map((result, i) =>
              object === 'Order' &&
              !(inserted['OrderItem'] ?? []).some((item) => item['OrderId'] === rows[i]['Id'])
                ? { ...result, success: false, errors: [NO_PRODUCT] }
                : result,
            );
          const graph = makeGraph(
            [makeNode('Account'), makeNode('Order'), ...graphNodes],
            [{ ...edge('Account', 'Order'), required: true }],
          );
          return { ...run, graph };
        }
        const rooted = { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' };
        /** What the run says of the items of its orders in draft, `n` of them. */
        const itemsOfDrafts = (n: number) => ({
          objectApiName: 'OrderItem',
          stage: 'scope',
          failedCount: 0,
          samples: [{ recordSummary: `OrderItem: ${n} left out, past the graph` }],
        });

        it('activates an order past Draft with the items the cap left out, and them alone', async () => {
          // Run for real at the default cap, discovery reached an
          // opportunity's orders and not their items: the two activated
          // orders went in as drafts and the target refused them their
          // status back — "an order must include at least one product".
          const { orgDeps, inserted, updated, graph } = capped();

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(inserted['OrderItem']).toEqual([{ Description: 'Item', OrderId: 'Order:First' }]);
          expect(updated).toEqual([
            { object: 'Order', rows: [{ Id: 'Order:First', Status: 'Live' }] },
          ]);
          // A draft goes in as it is and needs no item: the cap left its
          // items out, out they stay, and the run says so.
          expect(summary.readByObject).toContainEqual({ objectApiName: 'OrderItem', read: 1 });
          expect(summary.errors).toMatchObject([itemsOfDrafts(1)]);
        });

        it('says in a dry run the items a real run writes for the orders it activates', async () => {
          const { orgDeps, inserted, graph } = capped();

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { ...rooted, dryRun: true },
          );

          expect(inserted).toEqual({});
          expect(progressEvents.map((e) => e.message)).toContain(
            '[dry-run] OrderItem: 1 record(s) would be inserted',
          );
          expect(summary.wouldInsertCount).toBe(4);
          expect(summary.errors).toMatchObject([itemsOfDrafts(1)]);
        });

        it('leaves out the items of a graph that holds them and leaves them out', async () => {
          // Unchecked, or empty in the whole org: the restore says what it
          // could not give back.
          const { orgDeps, inserted, graph } = capped({
            graphNodes: [makeNode('OrderItem', { included: false })],
          });
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(read['OrderItem']).toBeUndefined();
          expect(inserted['OrderItem']).toBeUndefined();
          expect(summary.errors).toEqual([
            expect.objectContaining({
              objectApiName: 'Order',
              failedCount: 1,
              samples: [
                {
                  recordSummary: 'Order Order:First Status=Live',
                  messages: [NO_PRODUCT, expect.stringContaining('It stays a draft.')],
                },
              ],
            }),
          ]);
        });

        describe('when the user excluded the items by name', () => {
          /** What the run says of the activated order it leaves a draft. */
          const LEFT_A_DRAFT_FOR_ITEMS = {
            objectApiName: 'Order',
            stage: 'insert',
            failedCount: 1,
            attemptedCount: 1,
            samples: [
              {
                recordSummary: `Order ${ORDER} Status=Live`,
                messages: [
                  'Left a draft: the platform gives Order this status only with OrderItem ' +
                    'records under it, and OrderItem is excluded from this run.',
                ],
              },
            ],
            leftDraftAsAsked: true,
          };

          it('reads none of them, and says which orders it leaves drafts instead of asking the target to activate them', async () => {
            // Excluded on the graph's node alone, an object discovery never
            // reached was no exclusion: the run added the items all the same.
            const { orgDeps, inserted, updated, graph } = capped();
            const read = recordReads(orgDeps);

            const summary = await new ForgeExecutor(orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              { ...rooted, excludedObjects: ['OrderItem'] },
            );

            expect(read['OrderItem']).toBeUndefined();
            expect(inserted['OrderItem']).toBeUndefined();
            // Both orders go in as drafts, and the target is not asked what
            // it refuses: an order activated with no product.
            expect(inserted['Order'].map((r) => r['Status'])).toEqual(['Open', 'Open']);
            expect(updated).toEqual([]);
            expect(summary.errors).toEqual([
              {
                ...LEFT_A_DRAFT_FOR_ITEMS,
                samples: [
                  {
                    ...LEFT_A_DRAFT_FOR_ITEMS.samples[0],
                    recordSummary: `Order Order:First Status=Live`,
                  },
                ],
              },
            ]);
          });

          it('says in a dry run which orders a real run leaves drafts', async () => {
            const { orgDeps, inserted, graph } = capped();

            const summary = await new ForgeExecutor(orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              { ...rooted, dryRun: true, excludedObjects: ['OrderItem'] },
            );

            expect(inserted).toEqual({});
            expect(summary.errors).toEqual([LEFT_A_DRAFT_FOR_ITEMS]);
          });
        });

        it('brings no item when no order it reads is past Draft', async () => {
          const { orgDeps, inserted, updated, graph } = capped({ firstStatus: 'Open' });

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(inserted['Order']).toHaveLength(2);
          expect(inserted['OrderItem'] ?? []).toEqual([]);
          expect(summary.readByObject).toContainEqual({ objectApiName: 'OrderItem', read: 0 });
          expect(updated).toEqual([]);
          expect(summary.errors).toMatchObject([itemsOfDrafts(2)]);
        });

        it('keeps, of the items read again under orders read late, those of the orders past Draft alone', async () => {
          // The quote nothing named at its turn is read after the first pass,
          // the orders again under it, and the items again under the orders
          // that brings: every one of those went to the target, a draft's
          // too, and the orders past Draft among them were not known as such.
          const OPPORTUNITY = '006000000000001AAA';
          const QUOTE = '0Q0000000000001AAA';
          const LATE_ORDER = '801000000000005AAA';
          const { orgDeps, inserted, updated } = fakeOrgs(
            {
              Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal' }],
              Quote: [{ Id: QUOTE, Name: 'Offer', Last_Order__c: null }],
              Order: [
                {
                  Id: ORDER,
                  Name: 'First',
                  Opportunity__c: OPPORTUNITY,
                  Quote__c: QUOTE,
                  Status: 'Live',
                },
                {
                  Id: DRAFT_ORDER,
                  Name: 'Pending',
                  Opportunity__c: null,
                  Quote__c: QUOTE,
                  Status: 'Open',
                },
                {
                  Id: LATE_ORDER,
                  Name: 'Late',
                  Opportunity__c: null,
                  Quote__c: QUOTE,
                  Status: 'Live',
                },
              ],
              OrderItem: [
                { Id: ITEM, Description: 'Item', OrderId: ORDER },
                { Id: DRAFT_ITEM, Description: 'Pending item', OrderId: DRAFT_ORDER },
                { Id: '802000000000005AAA', Description: 'Late item', OrderId: LATE_ORDER },
              ],
            },
            {
              Opportunity: [idField, text('Name')],
              Quote: [idField, text('Name'), lookup('Last_Order__c', 'Order')],
              Order: [
                idField,
                text('Name'),
                lookup('Opportunity__c', 'Opportunity'),
                lookup('Quote__c', 'Quote'),
                text('Status'),
              ],
              OrderItem: [idField, text('Description'), lookup('OrderId', 'Order', true)],
            },
          );
          const query = orgDeps.queryRecords;
          orgDeps.queryRecords = async (org, soql, onTruncated) =>
            soql === 'SELECT ApiName, StatusCode FROM OrderStatus'
              ? [
                  { ApiName: 'Open', StatusCode: 'Draft' },
                  { ApiName: 'Live', StatusCode: 'Activated' },
                ]
              : query(org, soql, onTruncated);
          // The quote and the orders name each other: the graph's order
          // stands, the quote's turn first. The cap left the items out.
          const graph = makeGraph(
            [makeNode('Opportunity'), makeNode('Quote'), makeNode('Order')],
            [edge('Opportunity', 'Order'), edge('Quote', 'Order'), edge('Order', 'Quote')],
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
          );

          expect(inserted['Order'].map((r) => r['Name'])).toEqual(['First', 'Pending', 'Late']);
          expect(inserted['OrderItem']).toEqual([
            { Description: 'Item', OrderId: 'Order:First' },
            { Description: 'Late item', OrderId: 'Order:Late' },
          ]);
          expect(summary.readByObject).toContainEqual({ objectApiName: 'OrderItem', read: 2 });
          expect(updated).toContainEqual({
            object: 'Order',
            rows: [
              { Id: 'Order:First', Status: 'Live' },
              { Id: 'Order:Late', Status: 'Live' },
            ],
          });
        });
      });

      describe('fetched as the parent of a record the run writes', () => {
        const DELIVERY = 'a01000000000001AAA';

        /**
         * A delivery of the account that cannot be written without its order,
         * an order the graph does not reach: copied as an orphan parent, it
         * went over activated and was refused, and the delivery with it. Read
         * by id now, as a parent outside the graph, it goes in a turn of its
         * own, with its lookup at the account the clone writes set.
         */
        function deliveries(rows: FakeRow[]) {
          const orgs = activatedOrder({ Delivery__c: rows }, [], {
            Delivery__c: [
              idField,
              text('Name'),
              lookup('Account__c', 'Account'),
              lookup('Order__c', 'Order', true),
            ],
          });
          const graph = makeGraph(
            [makeNode('Account'), makeNode('Delivery__c')],
            [edge('Account', 'Delivery__c')],
          );
          return { ...orgs, graph };
        }

        it('writes it as a draft, and gives it its status back with the orders the run cloned', async () => {
          const { orgDeps, inserted, updated, graph } = deliveries([
            { Id: DELIVERY, Name: 'Truck', Account__c: ACCOUNT, Order__c: ORDER },
          ]);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { rootRecordId: ACCOUNT, rootObjectApiName: 'Account', expandOrphanParents: true },
          );

          expect(inserted['Order']).toEqual([
            { Name: 'First', AccountId: 'Account:Acme', Status: 'Open' },
          ]);
          expect(inserted['Delivery__c']).toEqual([
            { Name: 'Truck', Account__c: 'Account:Acme', Order__c: 'Order:First' },
          ]);
          expect(updated).toEqual([
            { object: 'Order', rows: [{ Id: 'Order:First', Status: 'Live' }] },
          ]);
          expect(summary.errors).toEqual([]);
        });

        it('says so when a cancelled run leaves it a draft', async () => {
          const { orgDeps, updated, graph } = deliveries([
            { Id: DELIVERY, Name: 'Truck', Account__c: ACCOUNT, Order__c: ORDER },
            { Id: 'a01000000000002AAA', Name: 'Van', Account__c: ACCOUNT, Order__c: ORDER },
          ]);
          orgDeps.batchStrategy = oneRecordPerCall;
          const executor = new ForgeExecutor(orgDeps);
          const insert = orgDeps.insertRecords;
          orgDeps.insertRecords = async (org, object, rows) => {
            // Cancelled while the first delivery is written: the second never is.
            if (object === 'Delivery__c') executor.abort();
            return insert(org, object, rows);
          };

          const error = await executor
            .execute(graph, 'src', 'tgt', onProgress, {
              rootRecordId: ACCOUNT,
              rootObjectApiName: 'Account',
              expandOrphanParents: true,
            })
            .catch((err: unknown) => err);

          expect(error).toBeInstanceOf(ForgeAbortedError);
          expect(updated).toEqual([]);
          expect(partialSummaryOf(error)?.errors).toEqual([
            {
              objectApiName: 'Order',
              stage: 'insert',
              failedCount: 1,
              attemptedCount: 1,
              leftDraft: true,
              samples: [
                { recordSummary: 'Order Order:First Status=Live', messages: [LEFT_A_DRAFT] },
              ],
            },
          ]);
        });
      });
    });

    it('writes a root opportunity after its account, instead of patching the account in afterwards', async () => {
      // A line of the opportunity has a required lookup, so the order is
      // settled on required edges — and the opportunity, met first, was
      // written first with its account left out and patched by pass 2.
      const OPPORTUNITY = '006000000000001AAA';
      const { orgDeps, inserted, updated } = fakeOrgs(
        {
          Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', AccountId: ACCOUNT }],
          Account: [{ Id: ACCOUNT, Name: 'Acme' }],
          OpportunityContactRole: [
            { Id: '00K000000000001AAA', Role: 'Buyer', OpportunityId: OPPORTUNITY },
          ],
        },
        {
          Opportunity: [idField, text('Name'), lookup('AccountId', 'Account')],
          Account: [idField, text('Name')],
          OpportunityContactRole: [
            idField,
            text('Role'),
            lookup('OpportunityId', 'Opportunity', true),
          ],
        },
      );
      const graph = makeGraph(
        [makeNode('Opportunity'), makeNode('Account'), makeNode('OpportunityContactRole')],
        [
          edge('Account', 'Opportunity'),
          { ...edge('Opportunity', 'OpportunityContactRole'), required: true },
        ],
      );

      const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: OPPORTUNITY,
        rootObjectApiName: 'Opportunity',
      });

      expect(Object.keys(inserted)).toEqual(['Account', 'Opportunity', 'OpportunityContactRole']);
      expect(inserted['Opportunity']).toEqual([{ Name: 'Deal', AccountId: 'Account:Acme' }]);
      expect(updated).toEqual([]);
      expect(summary.errors).toEqual([]);
    });

    it('writes a line after the opportunity it requires, where the graph lost that the lookup is required', async () => {
      // Discovery keeps one edge per pair of objects, and the one it met first
      // — the opportunity's list of its line items — says nothing of a
      // required lookup. The opportunity and the quote synced to it point at
      // each other, as do it and a contract: it always had a parent still to
      // write, its line never did, and parents first put the line first.
      const OPPORTUNITY = '006000000000001AAA';
      const QUOTE = '0Q0000000000001AAA';
      const CONTRACT = 'a0C000000000001AAA';
      const { orgDeps, inserted } = fakeOrgs(
        {
          Opportunity: [
            { Id: OPPORTUNITY, Name: 'Deal', SyncedQuoteId: QUOTE, Contract__c: CONTRACT },
          ],
          Quote: [{ Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY }],
          Contract__c: [{ Id: CONTRACT, Name: 'Frame', Opportunity__c: OPPORTUNITY }],
          OpportunityLineItem: [
            { Id: '00k000000000001AAA', Name: 'Line', OpportunityId: OPPORTUNITY },
          ],
          OpportunityContactRole: [
            { Id: '00K000000000001AAA', Role: 'Buyer', OpportunityId: OPPORTUNITY },
          ],
        },
        {
          Opportunity: [
            idField,
            text('Name'),
            lookup('SyncedQuoteId', 'Quote'),
            lookup('Contract__c', 'Contract__c'),
          ],
          Quote: [idField, text('Name'), lookup('OpportunityId', 'Opportunity')],
          Contract__c: [idField, text('Name'), lookup('Opportunity__c', 'Opportunity')],
          OpportunityLineItem: [
            idField,
            text('Name'),
            lookup('OpportunityId', 'Opportunity', true),
          ],
          OpportunityContactRole: [
            idField,
            text('Role'),
            lookup('OpportunityId', 'Opportunity', true),
          ],
        },
      );
      const insert = orgDeps.insertRecords;
      orgDeps.insertRecords = async (org, object, rows) => {
        // As the platform does: no line without its opportunity.
        if (object === 'OpportunityLineItem' && rows.some((r) => !r['OpportunityId'])) {
          return rows.map(() => ({
            id: '',
            success: false,
            errors: ['REQUIRED_FIELD_MISSING: Required fields are missing: [OpportunityId]'],
          }));
        }
        return insert(org, object, rows);
      };
      // In the order discovery met them: the line before the quote and the
      // contract, one level down from the opportunity.
      const graph = makeGraph(
        [
          makeNode('Opportunity'),
          makeNode('OpportunityLineItem'),
          makeNode('Quote'),
          makeNode('Contract__c'),
          makeNode('OpportunityContactRole'),
        ],
        [
          edge('Quote', 'Opportunity'),
          edge('Opportunity', 'Quote'),
          edge('Contract__c', 'Opportunity'),
          edge('Opportunity', 'Contract__c'),
          edge('Opportunity', 'OpportunityLineItem'),
          { ...edge('Opportunity', 'OpportunityContactRole'), required: true },
        ],
      );

      const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: OPPORTUNITY,
        rootObjectApiName: 'Opportunity',
      });

      const written = Object.keys(inserted);
      expect(written.indexOf('Opportunity')).toBeLessThan(written.indexOf('OpportunityLineItem'));
      expect(inserted['OpportunityLineItem']).toEqual([
        { Name: 'Line', OpportunityId: 'Opportunity:Deal' },
      ]);
      expect(summary.errors).toEqual([]);
    });

    it('writes a root opportunity and its lines when the quote synced to it is held back', async () => {
      // As a real org has it: the running user cannot use the quotes' record
      // types in the target, so every quote is held back. Parents first, the
      // quote now goes before the opportunity that points at it; a failed
      // parent, required or not, took the opportunity down with it, and every
      // line behind the opportunity.
      const OPPORTUNITY = '006000000000001AAA';
      const QUOTE = '0Q0000000000001AAA';
      const CONTRACT = 'a0C000000000001AAA';
      const OFFER = '012000000000001AAA';
      const { orgDeps, inserted } = fakeOrgs(
        {
          Opportunity: [
            { Id: OPPORTUNITY, Name: 'Deal', SyncedQuoteId: QUOTE, Contract__c: CONTRACT },
          ],
          Quote: [{ Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY, RecordTypeId: OFFER }],
          Contract__c: [{ Id: CONTRACT, Name: 'Frame', Opportunity__c: OPPORTUNITY }],
          OpportunityLineItem: [
            { Id: '00k000000000001AAA', Name: 'Line', OpportunityId: OPPORTUNITY },
          ],
        },
        {
          Opportunity: [
            idField,
            text('Name'),
            lookup('SyncedQuoteId', 'Quote'),
            lookup('Contract__c', 'Contract__c'),
          ],
          Quote: [
            idField,
            text('Name'),
            lookup('OpportunityId', 'Opportunity'),
            lookup('RecordTypeId', 'RecordType'),
          ],
          Contract__c: [idField, text('Name'), lookup('Opportunity__c', 'Opportunity')],
          OpportunityLineItem: [
            idField,
            text('Name'),
            lookup('OpportunityId', 'Opportunity', true),
          ],
        },
      );
      orgDeps.describeObject = async (_org, object) => ({
        keyPrefix: null,
        recordTypes:
          object === 'Quote'
            ? [
                {
                  recordTypeId: OFFER,
                  developerName: 'Offer',
                  name: 'Offer',
                  available: false,
                  active: true,
                  master: false,
                  defaultRecordTypeMapping: false,
                },
              ]
            : [],
      });
      const graph = makeGraph(
        [
          makeNode('Opportunity'),
          makeNode('Quote'),
          makeNode('Contract__c'),
          makeNode('OpportunityLineItem'),
        ],
        [
          edge('Quote', 'Opportunity'),
          edge('Opportunity', 'Quote'),
          edge('Contract__c', 'Opportunity'),
          edge('Opportunity', 'Contract__c'),
          { ...edge('Opportunity', 'OpportunityLineItem'), required: true },
        ],
      );

      const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: OPPORTUNITY,
        rootObjectApiName: 'Opportunity',
      });

      expect(inserted['Quote']).toBeUndefined();
      expect(inserted['Opportunity'].map((r) => r['Name'])).toEqual(['Deal']);
      expect(inserted['Contract__c'].map((r) => r['Name'])).toEqual(['Frame']);
      expect(inserted['OpportunityLineItem']).toEqual([
        { Name: 'Line', OpportunityId: 'Opportunity:Deal' },
      ]);
      // The quote is reported as held back, and the lookup at it as one the
      // second pass could not fill in.
      expect(summary.errors.map((e) => [e.objectApiName, e.stage])).toEqual([
        ['Quote', 'scope'],
        ['__pass2__', 'insert'],
      ]);
      expect(summary.errors[1].samples[0].messages[0]).toContain("'SyncedQuoteId'");
    });

    describe('a parent whose turn comes after its child', () => {
      const OPPORTUNITY = '006000000000001AAA';
      const FIRST_ORDER = '801000000000001AAA';
      const SECOND_ORDER = '801000000000002AAA';
      const ELSEWHERE_ORDER = '801000000000009AAA';

      /**
       * An opportunity with two orders, each with its action, and the graph
       * discovery leaves them in: the opportunity names one of its orders, so
       * the two sit in a cycle, and the actions come before the orders.
       */
      function ordersOfAnOpportunity() {
        const { orgDeps, inserted } = fakeOrgs(
          {
            Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Last_Order__c: FIRST_ORDER }],
            Order: [
              { Id: FIRST_ORDER, Name: 'First', Opportunity__c: OPPORTUNITY },
              { Id: SECOND_ORDER, Name: 'Second', Opportunity__c: OPPORTUNITY },
              { Id: ELSEWHERE_ORDER, Name: 'Elsewhere', Opportunity__c: '006000000000009AAA' },
            ],
            OrderAction: [
              { Id: '8OA000000000001AAA', Name: 'Add first', OrderId: FIRST_ORDER },
              { Id: '8OA000000000002AAA', Name: 'Add second', OrderId: SECOND_ORDER },
              { Id: '8OA000000000009AAA', Name: 'Add elsewhere', OrderId: ELSEWHERE_ORDER },
            ],
          },
          {
            Opportunity: [idField, text('Name'), lookup('Last_Order__c', 'Order')],
            Order: [idField, text('Name'), lookup('Opportunity__c', 'Opportunity')],
            OrderAction: [idField, text('Name'), lookup('OrderId', 'Order', true)],
          },
        );
        const graph = makeGraph(
          [makeNode('Opportunity'), makeNode('OrderAction'), makeNode('Order')],
          [
            edge('Opportunity', 'Order'),
            edge('Order', 'Opportunity'),
            { ...edge('Order', 'OrderAction'), required: true },
          ],
        );
        return { orgDeps, inserted, graph };
      }

      it('reads the action of every order of the opportunity, after the orders', async () => {
        // Read at its turn, the action was held to the orders met so far —
        // the one the opportunity names — and not to the orders under it.
        // Run for real, the orders met so far were an opportunity's id and a
        // quote's, put in scope as orders by lookups that can name nearly
        // any object: none of the eleven actions came with the clone.
        const { orgDeps, inserted, graph } = ordersOfAnOpportunity();
        const read = recordReads(orgDeps);

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        expect([...(read['OrderAction'] ?? [])].sort()).toEqual([
          '8OA000000000001AAA',
          '8OA000000000002AAA',
        ]);
        expect(inserted['Order'].map((r) => r['Name'])).toEqual(['First', 'Second']);
        expect(inserted['OrderAction'].map((r) => r['OrderId'])).toEqual([
          'Order:First',
          'Order:Second',
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('reads the root first, whatever parent it cannot be written without', async () => {
        // Every scope starts from the root. Held back until its account's
        // turn, the account was read by the ids named before the root was
        // read — a contact's — and the root's own account was never read.
        const ROOT_ACCOUNT = '001000000000001AAA';
        const OTHER_ACCOUNT = '001000000000002AAA';
        const { orgDeps, inserted } = fakeOrgs(
          {
            Order: [{ Id: FIRST_ORDER, Name: 'Root order', AccountId: ROOT_ACCOUNT }],
            Contact: [
              {
                Id: '003000000000001AAA',
                LastName: 'Buyer',
                Last_Order__c: FIRST_ORDER,
                AccountId: OTHER_ACCOUNT,
              },
            ],
            Account: [
              { Id: ROOT_ACCOUNT, Name: 'Root account' },
              { Id: OTHER_ACCOUNT, Name: 'Other account' },
            ],
          },
          {
            Order: [idField, text('Name'), lookup('AccountId', 'Account', true)],
            Contact: [
              idField,
              text('LastName'),
              lookup('Last_Order__c', 'Order'),
              lookup('AccountId', 'Account'),
            ],
            Account: [idField, text('Name'), lookup('Primary_Contact__c', 'Contact')],
          },
        );
        // A cycle through all three: the order the graph lists them in stands.
        const graph = makeGraph(
          [makeNode('Order'), makeNode('Contact'), makeNode('Account')],
          [
            { ...edge('Account', 'Order'), required: true },
            edge('Order', 'Contact'),
            edge('Contact', 'Account'),
          ],
        );

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: FIRST_ORDER,
          rootObjectApiName: 'Order',
        });

        expect(inserted['Account'].map((r) => r['Name']).sort()).toEqual([
          'Other account',
          'Root account',
        ]);
        expect(inserted['Order']).toEqual([
          expect.objectContaining({ Name: 'Root order', AccountId: 'Account:Root account' }),
        ]);
      });

      it('lists what a dry run would insert of them', async () => {
        const { orgDeps, graph } = ordersOfAnOpportunity();

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
          dryRun: true,
        });

        expect(progressEvents.map((e) => e.message)).toContain(
          '[dry-run] OrderAction: 2 record(s) would be inserted',
        );
      });

      describe('a record read under an action that waits for its order', () => {
        // A note hangs from an order action, and some notes name the
        // opportunity too. The action waits for the orders, whose turn comes
        // after the note's: read at its turn, the note was read under the
        // opportunity alone, and the notes of the actions read later were left
        // out without an error.
        const ACTION_NOTE = 'a0N000000000001AAA';
        const DEAL_NOTE = 'a0N000000000002AAA';

        /**
         * The opportunity's orders and their actions, with a note on the first
         * action, one on the second that also names the opportunity, and one
         * on an action of another deal. The note's lookup at the action is
         * optional, or, with `required`, one it may not leave empty.
         */
        function notedOrders(required: boolean) {
          const { orgDeps, inserted } = fakeOrgs(
            {
              Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Last_Order__c: FIRST_ORDER }],
              Order: [
                { Id: FIRST_ORDER, Name: 'First', Opportunity__c: OPPORTUNITY },
                { Id: SECOND_ORDER, Name: 'Second', Opportunity__c: OPPORTUNITY },
                { Id: ELSEWHERE_ORDER, Name: 'Elsewhere', Opportunity__c: '006000000000009AAA' },
              ],
              OrderAction: [
                { Id: '8OA000000000001AAA', Name: 'Add first', OrderId: FIRST_ORDER },
                { Id: '8OA000000000002AAA', Name: 'Add second', OrderId: SECOND_ORDER },
                { Id: '8OA000000000009AAA', Name: 'Add elsewhere', OrderId: ELSEWHERE_ORDER },
              ],
              Order_Note__c: [
                {
                  Id: ACTION_NOTE,
                  Name: 'On the first action',
                  Order_Action__c: '8OA000000000001AAA',
                  Opportunity__c: null,
                },
                {
                  Id: DEAL_NOTE,
                  Name: 'On the deal',
                  Order_Action__c: '8OA000000000002AAA',
                  Opportunity__c: OPPORTUNITY,
                },
                {
                  Id: 'a0N000000000009AAA',
                  Name: 'Elsewhere',
                  Order_Action__c: '8OA000000000009AAA',
                  Opportunity__c: null,
                },
              ],
            },
            {
              Opportunity: [idField, text('Name'), lookup('Last_Order__c', 'Order')],
              Order: [idField, text('Name'), lookup('Opportunity__c', 'Opportunity')],
              OrderAction: [idField, text('Name'), lookup('OrderId', 'Order', true)],
              Order_Note__c: [
                idField,
                text('Name'),
                lookup('Order_Action__c', 'OrderAction', required),
                lookup('Opportunity__c', 'Opportunity'),
              ],
            },
          );
          // A cycle through the opportunity and its orders: the graph's order
          // stands, the action's turn first, then the note's, then the orders'.
          const graph = makeGraph(
            [
              makeNode('Opportunity'),
              makeNode('OrderAction'),
              makeNode('Order_Note__c'),
              makeNode('Order'),
            ],
            [
              edge('Opportunity', 'Order'),
              edge('Order', 'Opportunity'),
              { ...edge('Order', 'OrderAction'), required: true },
              { ...edge('OrderAction', 'Order_Note__c'), required },
              edge('Opportunity', 'Order_Note__c'),
            ],
          );
          return { orgDeps, inserted, graph };
        }
        const rooted = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };
        const written = [
          {
            Name: 'On the deal',
            Order_Action__c: 'OrderAction:Add second',
            Opportunity__c: 'Opportunity:Deal',
          },
          { Name: 'On the first action', Order_Action__c: 'OrderAction:Add first' },
        ];

        it('reads again under the actions, once read, a note read at its turn through an optional lookup', async () => {
          const { orgDeps, inserted, graph } = notedOrders(false);
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(read['Order_Note__c']).toEqual(new Set([ACTION_NOTE, DEAL_NOTE]));
          expect(inserted['Order_Note__c']).toEqual(written);
          expect(summary.readByObject.find((r) => r.objectApiName === 'Order_Note__c')?.read).toBe(
            2,
          );
          expect(summary.errors).toEqual([]);
        });

        it('reads again under the actions, once read, a note held to them by a lookup it may not leave empty', async () => {
          const { orgDeps, inserted, graph } = notedOrders(true);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(inserted['Order_Note__c']).toEqual(written);
          expect(summary.errors).toEqual([]);
        });

        it('still reads the note at its turn, before the orders: what it names is known to what comes after', async () => {
          // Held back until the actions were read, the note named nothing
          // before the orders' turn. Run between two sandboxes, quote lines
          // held back so named no quote before the opportunity's turn, and the
          // orders were read without the account, four of eleven.
          const { orgDeps, graph } = notedOrders(false);
          const sent: string[] = [];
          const query = orgDeps.queryRecords;
          orgDeps.queryRecords = async (org, soql, onTruncated) => {
            if (org === 'src') sent.push(/\bFROM (\w+)/.exec(soql)?.[1] ?? '');
            return query(org, soql, onTruncated);
          };

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, rooted);

          expect(sent.indexOf('Order_Note__c')).toBeLessThan(sent.indexOf('Order'));
          expect(sent.lastIndexOf('Order_Note__c')).toBeGreaterThan(sent.indexOf('OrderAction'));
        });

        it('reads under the notes read again the comments of those notes only, not of one an order named since', async () => {
          // An order pins a note of another deal: named after the notes were
          // read, it is a note no read takes, and a comment under it is not the
          // clone's.
          const { orgDeps, inserted, graph } = notedOrders(false);
          const query = orgDeps.queryRecords;
          const extra: Record<string, FakeRow[]> = {
            Note_Comment__c: [
              { Id: 'a0K000000000001AAA', Name: 'On the first action', Note__c: ACTION_NOTE },
              { Id: 'a0K000000000009AAA', Name: 'Elsewhere', Note__c: 'a0N000000000009AAA' },
            ],
          };
          orgDeps.queryRecords = async (org, soql, onTruncated) => {
            const rows = await query(org, soql, onTruncated);
            if (/\bFROM Note_Comment__c\b/.test(soql)) return selectRows(extra, soql);
            return /\bFROM Order\b/.test(soql)
              ? rows.map((row) =>
                  row['Id'] === FIRST_ORDER
                    ? { ...row, Pinned_Note__c: 'a0N000000000009AAA' }
                    : row,
                )
              : rows;
          };
          const describe = orgDeps.describeFields;
          orgDeps.describeFields = async (org, object) => {
            if (object === 'Note_Comment__c') {
              return [idField, text('Name'), lookup('Note__c', 'Order_Note__c', true)];
            }
            const fields = await describe(org, object);
            return object === 'Order'
              ? [...fields, lookup('Pinned_Note__c', 'Order_Note__c')]
              : fields;
          };
          graph.nodes.push(makeNode('Note_Comment__c'));
          graph.edges.push({ ...edge('Order_Note__c', 'Note_Comment__c'), required: true });

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(inserted['Note_Comment__c']).toEqual([
            { Name: 'On the first action', Note__c: 'Order_Note__c:On the first action' },
          ]);
          // The note of the other deal is none of the clone's: the order goes
          // in without it, and says so.
          expect(summary.errors).toEqual([
            leftEmptyOutsideTheClone('Order', 'Pinned_Note__c', 'Order_Note__c', 1),
          ]);
        });

        it('says in a dry run what the second read would add', async () => {
          const { orgDeps, graph } = notedOrders(false);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { ...rooted, dryRun: true },
          );

          const said = progressEvents.map((e) => e.message);
          expect(said).toContain('[dry-run] Order_Note__c: 1 record(s) would be inserted');
          expect(said).toContain(
            '[dry-run] Order_Note__c: 1 more record(s) would be inserted, under the OrderAction records read after it',
          );
          expect(summary.wouldInsertCount).toBe(
            1 /* opportunity */ + 2 /* orders */ + 2 /* actions */ + 2 /* notes */,
          );
        });
      });

      describe('a parent put off, nothing having named it at its turn', () => {
        // A shipment's lines cannot be written without their shipment, and
        // the two sit in a cycle. At the shipment's turn nothing had named it
        // yet, so it was put off, and the lines were read under the warehouse
        // alone: the one line of the shipment the warehouse holds came with
        // the clone, and the shipment it named was read after, without its
        // two other lines. Run between two sandboxes, a product's clone read
        // one of an opportunity's three lines so.
        const WAREHOUSE = 'a0W000000000001AAA';
        const SHIPMENT = 'a0S000000000001AAA';
        const MAIN_LINE = 'a0L000000000001AAA';
        const lines: FakeRow[] = [
          {
            Id: MAIN_LINE,
            Name: 'From main',
            Shipment__c: SHIPMENT,
            Warehouse__c: WAREHOUSE,
          },
          {
            Id: 'a0L000000000002AAA',
            Name: 'From north',
            Shipment__c: SHIPMENT,
            Warehouse__c: 'a0W000000000002AAA',
          },
          {
            Id: 'a0L000000000003AAA',
            Name: 'Picked up',
            Shipment__c: SHIPMENT,
            Warehouse__c: null,
          },
          {
            Id: 'a0L000000000009AAA',
            Name: 'Elsewhere',
            Shipment__c: 'a0S000000000009AAA',
            Warehouse__c: 'a0W000000000002AAA',
          },
        ];
        const shipments: FakeRow[] = [
          { Id: SHIPMENT, Name: 'Outbound', First_Line__c: null },
          { Id: 'a0S000000000009AAA', Name: 'Elsewhere', First_Line__c: null },
        ];
        const rooted = { rootRecordId: WAREHOUSE, rootObjectApiName: 'Warehouse__c' };
        const everyLineOfTheShipment = ['From main', 'From north', 'Picked up'];

        /**
         * A warehouse, the lines it ships, and the shipment they belong to,
         * with the shipment's turn after the lines' or before it: each in a
         * cycle with the other, the graph's order stands.
         */
        function shippedFrom(first: 'line' | 'shipment') {
          const { orgDeps, inserted } = fakeOrgs(
            {
              Warehouse__c: [{ Id: WAREHOUSE, Name: 'Main' }],
              Shipment__c: shipments,
              Shipment_Line__c: lines,
            },
            {
              Warehouse__c: [idField, text('Name')],
              Shipment__c: [idField, text('Name'), lookup('First_Line__c', 'Shipment_Line__c')],
              Shipment_Line__c: [
                idField,
                text('Name'),
                lookup('Shipment__c', 'Shipment__c', true),
                lookup('Warehouse__c', 'Warehouse__c'),
              ],
            },
          );
          const cycle =
            first === 'line'
              ? [makeNode('Shipment_Line__c'), makeNode('Shipment__c')]
              : [makeNode('Shipment__c'), makeNode('Shipment_Line__c')];
          const graph = makeGraph(
            [makeNode('Warehouse__c'), ...cycle],
            [
              edge('Warehouse__c', 'Shipment_Line__c'),
              { ...edge('Shipment__c', 'Shipment_Line__c'), required: true },
              edge('Shipment_Line__c', 'Shipment__c'),
            ],
          );
          return { orgDeps, inserted, graph };
        }

        it('reads again under the shipment, once read, the lines that waited for it', async () => {
          const { orgDeps, inserted, graph } = shippedFrom('line');
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(inserted['Shipment__c'].map((r) => r['Name'])).toEqual(['Outbound']);
          expect(inserted['Shipment_Line__c'].map((r) => r['Name'])).toEqual(
            everyLineOfTheShipment,
          );
          expect(new Set(inserted['Shipment_Line__c'].map((r) => r['Shipment__c']))).toEqual(
            new Set(['Shipment__c:Outbound']),
          );
          // The line of another shipment is none of the clone's.
          expect(read['Shipment_Line__c']?.has('a0L000000000009AAA')).toBe(false);
          expect(
            summary.readByObject.find((r) => r.objectApiName === 'Shipment_Line__c')?.read,
          ).toBe(3);
          // The other warehouse is none of the clone's either: its line goes
          // without it, said as a lookup left empty, no failure of the run.
          expect(summary.errors).toEqual([
            leftEmptyOutsideTheClone('Shipment_Line__c', 'Warehouse__c', 'Warehouse__c', 1),
          ]);
        });

        it('reads again under the shipment the lines read at their turn, the shipment put off at its own before', async () => {
          // Its turn over, the shipment is no parent the lines wait for, and
          // they were read under the warehouse alone all the same.
          const { orgDeps, inserted, graph } = shippedFrom('shipment');

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(inserted['Shipment_Line__c'].map((r) => r['Name'])).toEqual(
            everyLineOfTheShipment,
          );
          expect(summary.errors).toEqual([
            leftEmptyOutsideTheClone('Shipment_Line__c', 'Warehouse__c', 'Warehouse__c', 1),
          ]);
        });

        it('still reads the lines when the shipment is put off: they are what names it', async () => {
          // Held back until the shipment was read, the lines named nothing of
          // it before its second ask, and nothing else did: the shipment was
          // left out, and every line with it.
          const { orgDeps, graph } = shippedFrom('line');
          const sent: string[] = [];
          const query = orgDeps.queryRecords;
          orgDeps.queryRecords = async (org, soql, onTruncated) => {
            if (org === 'src') sent.push(/\bFROM (\w+)/.exec(soql)?.[1] ?? '');
            return query(org, soql, onTruncated);
          };

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, rooted);

          expect(sent.indexOf('Shipment_Line__c')).toBeLessThan(sent.indexOf('Shipment__c'));
          expect(sent.lastIndexOf('Shipment_Line__c')).toBeGreaterThan(sent.indexOf('Shipment__c'));
        });

        it('says in a dry run what the read under the shipment would add', async () => {
          const { orgDeps, graph } = shippedFrom('line');

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { ...rooted, dryRun: true },
          );

          const said = progressEvents.map((e) => e.message);
          expect(said).toContain('[dry-run] Shipment_Line__c: 1 record(s) would be inserted');
          expect(said).toContain(
            '[dry-run] Shipment_Line__c: 2 more record(s) would be inserted, under the Shipment__c records read after it',
          );
          expect(summary.wouldInsertCount).toBe(1 /* warehouse */ + 1 /* shipment */ + 3);
        });

        it('reads again under the shipment the lines read before it after the first pass, when a product names one of them', async () => {
          // The lines had nothing to be read under at their release, and were
          // put off in turn. The product the warehouse sells names a line, so
          // the lines are read after the catalog and before the shipment they
          // name: read then, they were the product's line alone.
          const PRODUCT = '01t000000000001AAA';
          const { orgDeps, inserted } = fakeOrgs(
            {
              Warehouse__c: [{ Id: WAREHOUSE, Name: 'Main', Main_Product__c: PRODUCT }],
              Product2: [{ Id: PRODUCT, Name: 'Widget', Sample_Line__c: MAIN_LINE }],
              Shipment__c: shipments,
              Shipment_Line__c: lines,
            },
            {
              Warehouse__c: [idField, text('Name'), lookup('Main_Product__c', 'Product2')],
              Product2: [idField, text('Name'), lookup('Sample_Line__c', 'Shipment_Line__c')],
              Shipment__c: [idField, text('Name'), lookup('First_Line__c', 'Shipment_Line__c')],
              Shipment_Line__c: [idField, text('Name'), lookup('Shipment__c', 'Shipment__c', true)],
            },
          );
          const graph = makeGraph(
            [
              makeNode('Warehouse__c'),
              makeNode('Product2'),
              makeNode('Shipment_Line__c'),
              makeNode('Shipment__c'),
            ],
            [
              edge('Product2', 'Warehouse__c'),
              edge('Shipment_Line__c', 'Product2'),
              { ...edge('Shipment__c', 'Shipment_Line__c'), required: true },
              edge('Shipment_Line__c', 'Shipment__c'),
            ],
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(inserted['Shipment_Line__c'].map((r) => r['Name'])).toEqual(
            everyLineOfTheShipment,
          );
          expect(summary.errors.filter((e) => e.objectApiName !== '__pass2__')).toEqual([]);
        });

        it('reads again under the shipment a note read at its turn through a lookup it may leave empty', async () => {
          // The note's turn comes before the lines that name the shipment: read
          // under the warehouse alone, and not again once the shipment was
          // read, the note on the shipment was left out without a word.
          const { orgDeps, inserted } = fakeOrgs(
            {
              Warehouse__c: [{ Id: WAREHOUSE, Name: 'Main' }],
              Shipment__c: shipments,
              Shipment_Line__c: lines,
              Shipment_Note__c: [
                { Id: 'a0T000000000001AAA', Name: 'On the warehouse', Warehouse__c: WAREHOUSE },
                { Id: 'a0T000000000002AAA', Name: 'On the shipment', Shipment__c: SHIPMENT },
                {
                  Id: 'a0T000000000009AAA',
                  Name: 'Elsewhere',
                  Shipment__c: 'a0S000000000009AAA',
                },
              ],
            },
            {
              Warehouse__c: [idField, text('Name')],
              Shipment__c: [idField, text('Name'), lookup('First_Line__c', 'Shipment_Line__c')],
              Shipment_Line__c: [
                idField,
                text('Name'),
                lookup('Shipment__c', 'Shipment__c', true),
                lookup('Warehouse__c', 'Warehouse__c'),
              ],
              Shipment_Note__c: [
                idField,
                text('Name'),
                lookup('Warehouse__c', 'Warehouse__c'),
                lookup('Shipment__c', 'Shipment__c'),
              ],
            },
          );
          const read = recordReads(orgDeps);
          const graph = makeGraph(
            [
              makeNode('Warehouse__c'),
              makeNode('Shipment__c'),
              makeNode('Shipment_Note__c'),
              makeNode('Shipment_Line__c'),
            ],
            [
              edge('Warehouse__c', 'Shipment_Line__c'),
              { ...edge('Shipment__c', 'Shipment_Line__c'), required: true },
              edge('Shipment_Line__c', 'Shipment__c'),
              edge('Warehouse__c', 'Shipment_Note__c'),
              edge('Shipment__c', 'Shipment_Note__c'),
            ],
          );

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, rooted);

          expect(read['Shipment_Note__c']).toEqual(
            new Set(['a0T000000000001AAA', 'a0T000000000002AAA']),
          );
          expect(inserted['Shipment_Note__c']).toEqual([
            { Name: 'On the warehouse', Warehouse__c: 'Warehouse__c:Main' },
            { Name: 'On the shipment', Shipment__c: 'Shipment__c:Outbound' },
          ]);
        });

        it('reads again under a shipment read after the catalog only what cannot be written without it', async () => {
          // Read after the catalog, by what a product names, the shipment is
          // shared as the catalog is: its lines are read again under it, and
          // the note read before it under the warehouse is left as read.
          const PRODUCT = '01t000000000001AAA';
          const { orgDeps, inserted } = fakeOrgs(
            {
              Warehouse__c: [{ Id: WAREHOUSE, Name: 'Main', Main_Product__c: PRODUCT }],
              Product2: [{ Id: PRODUCT, Name: 'Widget', Sample_Line__c: MAIN_LINE }],
              Shipment__c: shipments,
              Shipment_Line__c: lines,
              Shipment_Note__c: [
                { Id: 'a0T000000000001AAA', Name: 'On the warehouse', Warehouse__c: WAREHOUSE },
                { Id: 'a0T000000000002AAA', Name: 'On the shipment', Shipment__c: SHIPMENT },
              ],
            },
            {
              Warehouse__c: [idField, text('Name'), lookup('Main_Product__c', 'Product2')],
              Product2: [idField, text('Name'), lookup('Sample_Line__c', 'Shipment_Line__c')],
              Shipment__c: [idField, text('Name'), lookup('First_Line__c', 'Shipment_Line__c')],
              Shipment_Line__c: [idField, text('Name'), lookup('Shipment__c', 'Shipment__c', true)],
              Shipment_Note__c: [
                idField,
                text('Name'),
                lookup('Warehouse__c', 'Warehouse__c'),
                lookup('Shipment__c', 'Shipment__c'),
              ],
            },
          );
          const graph = makeGraph(
            [
              makeNode('Warehouse__c'),
              makeNode('Product2'),
              makeNode('Shipment_Note__c'),
              makeNode('Shipment_Line__c'),
              makeNode('Shipment__c'),
            ],
            [
              edge('Product2', 'Warehouse__c'),
              edge('Shipment_Line__c', 'Product2'),
              { ...edge('Shipment__c', 'Shipment_Line__c'), required: true },
              edge('Shipment_Line__c', 'Shipment__c'),
              edge('Warehouse__c', 'Shipment_Note__c'),
              edge('Shipment__c', 'Shipment_Note__c'),
            ],
          );

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, rooted);

          expect(inserted['Shipment_Line__c'].map((r) => r['Name'])).toEqual(
            everyLineOfTheShipment,
          );
          expect(inserted['Shipment_Note__c']).toEqual([
            { Name: 'On the warehouse', Warehouse__c: 'Warehouse__c:Main' },
          ]);
        });

        it('still reads again under a shipment read after the catalog a note read while it waited for its turn', async () => {
          // The shipment waits for its carrier's turn, is put off at the end of
          // it, and is read after the catalog: the note read while it waited
          // was read out of the order of the pass, and is read again under it.
          const PRODUCT = '01t000000000001AAA';
          const CARRIER = 'a0C000000000001AAA';
          const { orgDeps, inserted } = fakeOrgs(
            {
              Warehouse__c: [{ Id: WAREHOUSE, Name: 'Main', Main_Product__c: PRODUCT }],
              Product2: [{ Id: PRODUCT, Name: 'Widget', Sample_Shipment__c: SHIPMENT }],
              Shipment__c: [{ Id: SHIPMENT, Name: 'Outbound', Carrier__c: CARRIER }],
              Carrier__c: [{ Id: CARRIER, Name: 'Road', Last_Shipment__c: null }],
              Shipment_Note__c: [
                { Id: 'a0T000000000001AAA', Name: 'On the warehouse', Warehouse__c: WAREHOUSE },
                { Id: 'a0T000000000002AAA', Name: 'On the shipment', Shipment__c: SHIPMENT },
              ],
            },
            {
              Warehouse__c: [idField, text('Name'), lookup('Main_Product__c', 'Product2')],
              Product2: [idField, text('Name'), lookup('Sample_Shipment__c', 'Shipment__c')],
              Shipment__c: [idField, text('Name'), lookup('Carrier__c', 'Carrier__c', true)],
              Carrier__c: [idField, text('Name'), lookup('Last_Shipment__c', 'Shipment__c')],
              Shipment_Note__c: [
                idField,
                text('Name'),
                lookup('Warehouse__c', 'Warehouse__c'),
                lookup('Shipment__c', 'Shipment__c'),
              ],
            },
          );
          const graph = makeGraph(
            [
              makeNode('Warehouse__c'),
              makeNode('Product2'),
              makeNode('Shipment__c'),
              makeNode('Shipment_Note__c'),
              makeNode('Carrier__c'),
            ],
            [
              edge('Product2', 'Warehouse__c'),
              edge('Shipment__c', 'Product2'),
              { ...edge('Carrier__c', 'Shipment__c'), required: true },
              edge('Shipment__c', 'Carrier__c'),
              edge('Warehouse__c', 'Shipment_Note__c'),
              edge('Shipment__c', 'Shipment_Note__c'),
            ],
          );

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, rooted);

          expect(inserted['Shipment_Note__c'].map((r) => r['Name'])).toEqual([
            'On the warehouse',
            'On the shipment',
          ]);
        });
      });

      describe('a record read before a parent put off, through a lookup it may leave empty', () => {
        // A note hangs from the opportunity or from a quote only the
        // opportunity's order names. At the quote's turn nothing had named
        // it, so it was put off, and the note was read under the opportunity
        // alone: not read again once the quote was, the note on the quote was
        // left out without a word, with what hangs under it. Between two
        // sandboxes, a product's clone read its quotes so, and the email and
        // the task on one of them were not cloned.
        const QUOTE = '0Q0000000000001AAA';
        const ELSEWHERE_QUOTE = '0Q0000000000009AAA';
        const QUOTE_NOTE = 'a0N000000000002AAA';
        const ELSEWHERE_NOTE = 'a0N000000000009AAA';

        /**
         * The opportunity, its order, the quote the order names, their notes
         * and what hangs under those, `levels` deep.
         */
        function notedQuote(levels: 1 | 3 | 4) {
          const tables: Record<string, FakeRow[]> = {
            Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Primary_Quote__c: null }],
            Order: [
              { Id: FIRST_ORDER, Name: 'First', Opportunity__c: OPPORTUNITY, Quote__c: QUOTE },
            ],
            Quote: [
              { Id: QUOTE, Name: 'Offer', Last_Order__c: null },
              { Id: ELSEWHERE_QUOTE, Name: 'Elsewhere', Last_Order__c: null },
            ],
            Note__c: [
              { Id: 'a0N000000000001AAA', Name: 'On the deal', Opportunity__c: OPPORTUNITY },
              { Id: QUOTE_NOTE, Name: 'On the offer', Quote__c: QUOTE },
              { Id: ELSEWHERE_NOTE, Name: 'Elsewhere', Quote__c: ELSEWHERE_QUOTE },
            ],
          };
          const fields: Record<string, FieldInfo[]> = {
            Opportunity: [idField, text('Name'), lookup('Primary_Quote__c', 'Quote')],
            Order: [
              idField,
              text('Name'),
              lookup('Opportunity__c', 'Opportunity'),
              lookup('Quote__c', 'Quote'),
            ],
            Quote: [idField, text('Name'), lookup('Last_Order__c', 'Order')],
            Note__c: [
              idField,
              text('Name'),
              lookup('Opportunity__c', 'Opportunity'),
              lookup('Quote__c', 'Quote'),
            ],
          };
          // The quote, the order and the opportunity name each other: the
          // graph's order stands, the quote's turn first, then the notes',
          // then the order's.
          const nodes = [makeNode('Opportunity'), makeNode('Quote'), makeNode('Note__c')];
          const edges = [
            edge('Quote', 'Opportunity'),
            edge('Opportunity', 'Order'),
            edge('Quote', 'Order'),
            edge('Order', 'Quote'),
            edge('Opportunity', 'Note__c'),
            edge('Quote', 'Note__c'),
          ];
          // Each level hangs from the one above it — a comment on a note, a
          // reply to the comment, a like of the reply — one row under the
          // deal's, one under the offer's, one elsewhere: each level is read at
          // its turn, under the deal's.
          const chain = ['Note_Comment__c', 'Comment_Reply__c', 'Reply_Like__c'].slice(
            0,
            levels - 1,
          );
          const whose: Record<string, string> = {
            1: 'on the deal',
            2: 'on the offer',
            9: 'elsewhere',
          };
          const noteOf: Record<string, string> = {
            1: 'a0N000000000001AAA',
            2: QUOTE_NOTE,
            9: ELSEWHERE_NOTE,
          };
          chain.forEach((object, i) => {
            const above = i === 0 ? 'Note__c' : chain[i - 1];
            tables[object] = ['1', '2', '9'].map((n) => ({
              Id: `a0${i + 1}00000000000${n}AAA`,
              Name: `${object} ${whose[n]}`,
              Parent__c: i === 0 ? noteOf[n] : `a0${i}00000000000${n}AAA`,
            }));
            fields[object] = [idField, text('Name'), lookup('Parent__c', above, true)];
            nodes.push(makeNode(object));
            edges.push({ ...edge(above, object), required: true });
          });
          nodes.push(makeNode('Order'));
          const { orgDeps, inserted } = fakeOrgs(tables, fields);
          return { orgDeps, inserted, graph: makeGraph(nodes, edges) };
        }
        const rooted = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

        it('reads it again under the quote once read, and what hangs under the rows that adds', async () => {
          const { orgDeps, inserted, graph } = notedQuote(3);
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(read['Note__c']).toEqual(new Set(['a0N000000000001AAA', QUOTE_NOTE]));
          expect(inserted['Note__c'].map((r) => r['Name'])).toEqual([
            'On the deal',
            'On the offer',
          ]);
          expect(inserted['Note_Comment__c']).toEqual([
            { Name: 'Note_Comment__c on the deal', Parent__c: 'Note__c:On the deal' },
            { Name: 'Note_Comment__c on the offer', Parent__c: 'Note__c:On the offer' },
          ]);
          expect(inserted['Comment_Reply__c'].map((r) => r['Parent__c'])).toEqual([
            'Note_Comment__c:Note_Comment__c on the deal',
            'Note_Comment__c:Note_Comment__c on the offer',
          ]);
          expect(summary.errors.filter((e) => e.objectApiName !== '__pass2__')).toEqual([]);
        });

        it('says in a dry run what each read again adds', async () => {
          const { orgDeps, graph } = notedQuote(3);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { ...rooted, dryRun: true },
          );

          const said = progressEvents.map((e) => e.message);
          expect(said).toContain(
            '[dry-run] Note__c: 1 more record(s) would be inserted, under the Quote records read after it',
          );
          expect(said).toContain(
            '[dry-run] Note_Comment__c: 1 more record(s) would be inserted, under the Note__c records read after it',
          );
          expect(summary.wouldInsertCount).toBe(
            1 /* opportunity */ +
              1 /* order */ +
              1 /* quote */ +
              2 /* notes */ +
              2 /* comments */ +
              2 /* replies */,
          );
        });

        it('follows the rows it adds three levels down, and no further', async () => {
          // Bounded: the like of the offer's reply is a level past it, and
          // stays out; the deal's, read at its turn, goes in.
          const { orgDeps, inserted, graph } = notedQuote(4);

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, rooted);

          expect(inserted['Comment_Reply__c']).toHaveLength(2);
          expect(inserted['Reply_Like__c'].map((r) => r['Name'])).toEqual([
            'Reply_Like__c on the deal',
          ]);
        });

        it('reads the root once, and none of its siblings under a parent read after it', async () => {
          // The root's object is read by the root's id alone: an opportunity
          // clone takes no other opportunity of the quote read after it.
          const { orgDeps, graph } = notedQuote(1);
          const sibling: FakeRow = {
            Id: '006000000000002AAA',
            Name: 'Sibling',
            Primary_Quote__c: QUOTE,
          };
          const query = orgDeps.queryRecords;
          orgDeps.queryRecords = async (org, soql, onTruncated) => {
            const rows = await query(org, soql, onTruncated);
            return /\bFROM Opportunity\b/.test(soql)
              ? [...rows, ...selectRows({ Opportunity: [sibling] }, soql)]
              : rows;
          };
          const read = recordReads(orgDeps);

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, rooted);

          expect(read['Opportunity']).toEqual(new Set([OPPORTUNITY]));
        });
      });

      describe('a record read before a parent whose own turn comes after it', () => {
        // Read at its turn, the parent is read in the order of the pass, and a
        // note read before it is not read again under its rows unless the
        // parent waited for its turn. Between two sandboxes, a product's clone
        // read a feed item so before the opportunity it is on — a tracked
        // change, which the platform writes itself; a post would be left out
        // the same way. Read again under every such parent, the clones of an
        // opportunity at both caps and of that product sent six, nineteen and
        // sixteen requests more, and brought no row.
        it('leaves it as it was read', async () => {
          const QUOTE = '0Q0000000000001AAA';
          const { orgDeps } = fakeOrgs(
            {
              Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Primary_Quote__c: null }],
              Quote: [{ Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY }],
              Note__c: [
                { Id: 'a0N000000000001AAA', Name: 'On the deal', Opportunity__c: OPPORTUNITY },
                { Id: 'a0N000000000002AAA', Name: 'On the offer', Quote__c: QUOTE },
              ],
            },
            {
              Opportunity: [idField, text('Name'), lookup('Primary_Quote__c', 'Quote')],
              Quote: [idField, text('Name'), lookup('OpportunityId', 'Opportunity')],
              Note__c: [
                idField,
                text('Name'),
                lookup('Opportunity__c', 'Opportunity'),
                lookup('Quote__c', 'Quote'),
              ],
            },
          );
          const read = recordReads(orgDeps);
          // The quote and the opportunity name each other: the note's turn first.
          const graph = makeGraph(
            [makeNode('Opportunity'), makeNode('Note__c'), makeNode('Quote')],
            [
              edge('Opportunity', 'Quote'),
              edge('Quote', 'Opportunity'),
              edge('Opportunity', 'Note__c'),
              edge('Quote', 'Note__c'),
            ],
          );

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
          });

          expect(read['Quote']).toEqual(new Set([QUOTE]));
          expect(read['Note__c']).toEqual(new Set(['a0N000000000001AAA']));
        });
      });
    });

    describe('a required lookup at an object the run does not read', () => {
      const FIRST_USER = '005000000000001AAA';
      const SECOND_USER = '005000000000002AAA';
      /** The system lookups every record carries, all three required, all at a User. */
      const auditFields: FieldInfo[] = [
        lookup('OwnerId', 'User', true),
        { ...lookup('CreatedById', 'User', true), createable: false },
        { ...lookup('LastModifiedById', 'User', true), createable: false },
      ];
      const madeBy = (user: string): FakeRow => ({
        OwnerId: user,
        CreatedById: user,
        LastModifiedById: user,
      });

      it('clones the contacts of the root account whoever owns, created or last changed them', async () => {
        // A User is never read: every lookup at one caches the id it meets,
        // and the required ones held each later read to the users the rows
        // before had named. Run against a sandbox, a contact of another user
        // would have been left out without an error.
        const { orgDeps, inserted } = fakeOrgs(
          {
            Account: [{ Id: ACCOUNT, Name: 'Root', ...madeBy(FIRST_USER) }],
            Contact: [
              { Id: KEY_CONTACT, LastName: 'Mine', AccountId: ACCOUNT, ...madeBy(FIRST_USER) },
              { Id: OTHER_CONTACT, LastName: 'Theirs', AccountId: ACCOUNT, ...madeBy(SECOND_USER) },
            ],
            AccountContactRelation: [
              {
                Id: '07k000000000001AAA',
                AccountId: ACCOUNT,
                ContactId: KEY_CONTACT,
                ...madeBy(FIRST_USER),
              },
              {
                Id: '07k000000000002AAA',
                AccountId: ACCOUNT,
                ContactId: OTHER_CONTACT,
                ...madeBy(SECOND_USER),
              },
              // The second contact's place at an account the run never reads:
              // still held out, by the account, which is read.
              {
                Id: '07k000000000003AAA',
                AccountId: ELSEWHERE_ACCOUNT,
                ContactId: OTHER_CONTACT,
                ...madeBy(SECOND_USER),
              },
            ],
          },
          {
            Account: [idField, text('Name'), ...auditFields],
            Contact: [idField, text('LastName'), lookup('AccountId', 'Account'), ...auditFields],
            AccountContactRelation: [
              idField,
              lookup('AccountId', 'Account', true),
              lookup('ContactId', 'Contact', true),
              ...auditFields.slice(1),
            ],
          },
        );
        const graph = makeGraph(
          [makeNode('Account'), makeNode('Contact'), makeNode('AccountContactRelation')],
          [
            edge('Account', 'Contact'),
            edge('Account', 'AccountContactRelation'),
            edge('Contact', 'AccountContactRelation'),
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        expect(inserted['Contact'].map((r) => r['LastName'])).toEqual(['Mine', 'Theirs']);
        expect(inserted['AccountContactRelation'].map((r) => r['ContactId'])).toEqual([
          'Contact:Mine',
          'Contact:Theirs',
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('holds price book entries to the standard book it matches, when the graph leaves price books out', async () => {
        // The standard book is never read, only matched, and the entries in
        // it can be written. A custom book the graph leaves out cannot be: its
        // entries stay out, as they did while every cached id narrowed.
        const PRODUCT = '01t000000000001AAA';
        const STANDARD_BOOK = '01s000000000001AAA';
        const CUSTOM_BOOK = '01s000000000002AAA';
        const { orgDeps, inserted } = fakeOrgs(
          {
            Product2: [{ Id: PRODUCT, Name: 'Widget' }],
            Pricebook2: [
              { Id: STANDARD_BOOK, IsStandard: true },
              { Id: CUSTOM_BOOK, IsStandard: false },
            ],
            PricebookEntry: [
              {
                Id: '01u000000000001AAA',
                Product2Id: PRODUCT,
                Pricebook2Id: STANDARD_BOOK,
                UnitPrice: '10',
              },
              {
                Id: '01u000000000002AAA',
                Product2Id: PRODUCT,
                Pricebook2Id: CUSTOM_BOOK,
                UnitPrice: '8',
              },
            ],
          },
          {
            Product2: [idField, text('Name')],
            PricebookEntry: [
              idField,
              lookup('Product2Id', 'Product2', true),
              lookup('Pricebook2Id', 'Pricebook2', true),
              text('UnitPrice'),
            ],
          },
        );
        const graph = makeGraph(
          [
            makeNode('Product2'),
            makeNode('PricebookEntry'),
            makeNode('Pricebook2', { included: false }),
          ],
          [edge('Product2', 'PricebookEntry')],
        );

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: PRODUCT,
          rootObjectApiName: 'Product2',
        });

        expect(inserted['PricebookEntry']).toEqual([
          { Product2Id: 'Product2:Widget', Pricebook2Id: STANDARD_BOOK, UnitPrice: '10' },
        ]);
      });

      it('reads no price of the product in a book a record names, when the graph leaves price books out', async () => {
        // The standard book is all the run takes of the object. The deal the
        // product names is priced from a custom book, which the run never
        // clones: held to every book the rows read had named, the product's
        // price in that book was read, and sent without its book. Run between
        // two sandboxes with price books left out, a product's clone read three
        // such prices beside its standard ones.
        const PRODUCT = '01t000000000001AAA';
        const STANDARD_BOOK = '01s000000000001AAA';
        const CUSTOM_BOOK = '01s000000000002AAA';
        const DEAL = '006000000000001AAA';
        const { orgDeps, inserted } = fakeOrgs(
          {
            Product2: [{ Id: PRODUCT, Name: 'Widget', Launch_Deal__c: DEAL }],
            Opportunity: [{ Id: DEAL, Name: 'Launch', Pricebook2Id: CUSTOM_BOOK }],
            Pricebook2: [
              { Id: STANDARD_BOOK, IsStandard: true },
              { Id: CUSTOM_BOOK, IsStandard: false },
            ],
            PricebookEntry: [
              {
                Id: '01u000000000001AAA',
                Product2Id: PRODUCT,
                Pricebook2Id: STANDARD_BOOK,
                UnitPrice: '10',
              },
              {
                Id: '01u000000000002AAA',
                Product2Id: PRODUCT,
                Pricebook2Id: CUSTOM_BOOK,
                UnitPrice: '8',
              },
            ],
          },
          {
            Product2: [idField, text('Name'), lookup('Launch_Deal__c', 'Opportunity')],
            Opportunity: [idField, text('Name'), lookup('Pricebook2Id', 'Pricebook2')],
            PricebookEntry: [
              idField,
              lookup('Product2Id', 'Product2', true),
              lookup('Pricebook2Id', 'Pricebook2', true),
              text('UnitPrice'),
            ],
          },
        );
        const read = recordReads(orgDeps);
        const graph = makeGraph(
          [
            makeNode('Product2'),
            makeNode('Opportunity'),
            makeNode('PricebookEntry'),
            makeNode('Pricebook2', { included: false }),
          ],
          [edge('Opportunity', 'Product2'), edge('Product2', 'PricebookEntry')],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: PRODUCT,
          rootObjectApiName: 'Product2',
        });

        expect(read['PricebookEntry']).toEqual(new Set(['01u000000000001AAA']));
        expect(inserted['PricebookEntry']).toEqual([
          { Product2Id: 'Product2:Widget', Pricebook2Id: STANDARD_BOOK, UnitPrice: '10' },
        ]);
        // The deal's own lookup at its book is the one left empty: the book is
        // left out, and so not in the clone.
        expect(summary.errors).toEqual([
          leftEmptyOutsideTheClone('Opportunity', 'Pricebook2Id', 'Pricebook2', 1),
        ]);
      });
    });

    describe('the categories a product is assigned to', () => {
      // A category is shared by every product assigned to it, and a catalog
      // by every category it holds. Read as any parent in scope is, the
      // category a product's assignment named brought the assignments of
      // other products, and the catalog every category it holds: run between
      // two sandboxes, a product's clone carried the twenty-four assignments
      // of its catalog, where the product has one, and its six categories.
      const PRODUCT = '01t000000000001AAA';
      const CATALOG = '0ZS000000000001AAA';
      const TOOLS = '0ZG000000000001AAA';
      const TOYS = '0ZG000000000002AAA';
      const assignment = (n: number, name: string, category: string): FakeRow => ({
        Id: `0ZR00000000000${n}AAA`,
        Name: name,
        ProductId: `01t00000000000${n}AAA`,
        ProductCategoryId: category,
        CatalogId: CATALOG,
      });
      const tables = (): Record<string, FakeRow[]> => ({
        Product2: [
          { Id: PRODUCT, Name: 'Widget' },
          { Id: '01t000000000002AAA', Name: 'Gadget' },
          { Id: '01t000000000003AAA', Name: 'Gizmo' },
        ],
        ProductCatalog: [{ Id: CATALOG, Name: 'Retail' }],
        ProductCategory: [
          { Id: TOOLS, Name: 'Tools', CatalogId: CATALOG, ParentCategoryId: null },
          { Id: TOYS, Name: 'Toys', CatalogId: CATALOG, ParentCategoryId: null },
        ],
        ProductCategoryProduct: [
          assignment(1, 'Widget in tools', TOOLS),
          assignment(2, 'Gadget in tools', TOOLS),
          assignment(3, 'Gizmo in toys', TOYS),
        ],
      });
      const fields: Record<string, FieldInfo[]> = {
        Product2: [idField, text('Name')],
        ProductCatalog: [idField, text('Name')],
        ProductCategory: [
          idField,
          text('Name'),
          lookup('CatalogId', 'ProductCatalog', true),
          lookup('ParentCategoryId', 'ProductCategory'),
        ],
        ProductCategoryProduct: [
          idField,
          text('Name'),
          lookup('ProductId', 'Product2', true),
          lookup('ProductCategoryId', 'ProductCategory', true),
          // The category's, set by the platform.
          { ...lookup('CatalogId', 'ProductCatalog', true), createable: false },
        ],
      };
      const rooted = { rootRecordId: PRODUCT, rootObjectApiName: 'Product2' };
      const ownAssignment = {
        Name: 'Widget in tools',
        ProductId: 'Product2:Widget',
        ProductCategoryId: 'ProductCategory:Tools',
      };

      it('clones the assignments of the product, with the category and catalog they name, and no other product of them', async () => {
        // As discovery walks them: the catalog and the categories come before
        // the assignments, and at their turn nothing has named either.
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);
        const read = recordReads(orgDeps);
        const graph = makeGraph(
          [
            makeNode('Product2'),
            makeNode('ProductCatalog'),
            makeNode('ProductCategory'),
            makeNode('ProductCategoryProduct'),
          ],
          [
            { ...edge('Product2', 'ProductCategoryProduct'), required: true },
            { ...edge('ProductCategory', 'ProductCategoryProduct'), required: true },
            { ...edge('ProductCatalog', 'ProductCategoryProduct'), required: true },
            { ...edge('ProductCatalog', 'ProductCategory'), required: true },
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph,
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(read['ProductCategoryProduct']).toEqual(new Set(['0ZR000000000001AAA']));
        expect(read['Product2']).toEqual(new Set([PRODUCT]));
        expect(inserted['ProductCategoryProduct']).toEqual([ownAssignment]);
        expect(inserted['ProductCategory']).toEqual([
          { Name: 'Tools', CatalogId: 'ProductCatalog:Retail' },
        ]);
        expect(inserted['ProductCatalog']).toEqual([{ Name: 'Retail' }]);
        expect(inserted['Product2']).toEqual([{ Name: 'Widget' }]);
        // The catalog, then the category, then the assignment that needs both.
        const written = Object.keys(inserted);
        expect(written.indexOf('ProductCatalog')).toBeLessThan(written.indexOf('ProductCategory'));
        expect(written.indexOf('ProductCategory')).toBeLessThan(
          written.indexOf('ProductCategoryProduct'),
        );
        expect(summary.errors).toEqual([]);
      });

      it('reads no other category of the catalog when the assignments come before the categories', async () => {
        // At the edge of the graph, the assignments' lookups unwalked: their
        // turn comes first, and they have named the category and the catalog
        // by the categories' turn.
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);
        const read = recordReads(orgDeps);
        const graph = makeGraph(
          [
            makeNode('Product2'),
            makeNode('ProductCategoryProduct'),
            makeNode('ProductCatalog'),
            makeNode('ProductCategory'),
          ],
          [
            { ...edge('Product2', 'ProductCategoryProduct'), required: true },
            { ...edge('ProductCatalog', 'ProductCategory'), required: true },
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph,
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(read['ProductCategory']).toEqual(new Set([TOOLS]));
        expect(inserted['ProductCategoryProduct']).toEqual([ownAssignment]);
        expect(inserted['ProductCategory']).toEqual([
          { Name: 'Tools', CatalogId: 'ProductCatalog:Retail' },
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('adds the category and catalog an assignment names when discovery stopped before them', async () => {
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);
        const graph = makeGraph(
          [makeNode('Product2'), makeNode('ProductCategoryProduct')],
          [{ ...edge('Product2', 'ProductCategoryProduct'), required: true }],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph,
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(inserted['ProductCategoryProduct']).toEqual([ownAssignment]);
        expect(inserted['ProductCategory']).toEqual([
          { Name: 'Tools', CatalogId: 'ProductCatalog:Retail' },
        ]);
        expect(inserted['ProductCatalog']).toEqual([{ Name: 'Retail' }]);
        expect(summary.errors).toEqual([]);
      });

      it('still clones every category of a catalog it is rooted at, and their assignments', async () => {
        // Reached from above, the catalog brings what is under it.
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);
        const graph = makeGraph(
          [
            makeNode('ProductCatalog'),
            makeNode('ProductCategory'),
            makeNode('ProductCategoryProduct'),
            makeNode('Product2'),
          ],
          [
            { ...edge('ProductCatalog', 'ProductCategory'), required: true },
            { ...edge('ProductCategory', 'ProductCategoryProduct'), required: true },
            { ...edge('ProductCatalog', 'ProductCategoryProduct'), required: true },
            { ...edge('Product2', 'ProductCategoryProduct'), required: true },
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: CATALOG,
          rootObjectApiName: 'ProductCatalog',
        });

        expect(inserted['ProductCategory'].map((r) => r['Name'])).toEqual(['Tools', 'Toys']);
        expect(inserted['ProductCategoryProduct'].map((r) => r['Name'])).toEqual([
          'Widget in tools',
          'Gadget in tools',
          'Gizmo in toys',
        ]);
        expect(inserted['Product2'].map((r) => r['Name'])).toEqual(['Widget', 'Gadget', 'Gizmo']);
        expect(summary.errors).toEqual([]);
      });

      describe('a category deeper in its tree than one level', () => {
        // The category an assignment names is read with the catalog, and the
        // parent its row names by the catalog's second read. That parent's
        // own parent was named then, and read by nothing: the parent went to
        // the target without it, and the second pass reported the lookup.
        const HARDWARE = '0ZG000000000003AAA';
        const EVERYTHING = '0ZG000000000004AAA';
        const OUTDOORS = '0ZG000000000005AAA';
        const tree = (): Record<string, FakeRow[]> => ({
          ...tables(),
          ProductCategory: [
            { Id: TOOLS, Name: 'Tools', CatalogId: CATALOG, ParentCategoryId: HARDWARE },
            { Id: HARDWARE, Name: 'Hardware', CatalogId: CATALOG, ParentCategoryId: EVERYTHING },
            { Id: EVERYTHING, Name: 'Everything', CatalogId: CATALOG, ParentCategoryId: null },
            { Id: TOYS, Name: 'Toys', CatalogId: CATALOG, ParentCategoryId: EVERYTHING },
            { Id: OUTDOORS, Name: 'Outdoors', CatalogId: CATALOG, ParentCategoryId: HARDWARE },
          ],
        });
        const walked = (): ForgeGraph =>
          makeGraph(
            [
              makeNode('Product2'),
              makeNode('ProductCatalog'),
              makeNode('ProductCategory'),
              makeNode('ProductCategoryProduct'),
            ],
            [
              { ...edge('Product2', 'ProductCategoryProduct'), required: true },
              { ...edge('ProductCategory', 'ProductCategoryProduct'), required: true },
              { ...edge('ProductCatalog', 'ProductCategoryProduct'), required: true },
              { ...edge('ProductCatalog', 'ProductCategory'), required: true },
            ],
          );

        it('reads the category an assignment names up its tree to the top, and no other branch of it', async () => {
          const { orgDeps, inserted, updated } = fakeOrgs(tree(), fields);
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            walked(),
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(read['ProductCategory']).toEqual(new Set([TOOLS, HARDWARE, EVERYTHING]));
          expect(inserted['ProductCategory'].map((r) => r['Name']).sort()).toEqual([
            'Everything',
            'Hardware',
            'Tools',
          ]);
          // Each category given the parent the source gives it.
          const parentOf = new Map(
            updated
              .filter(({ object }) => object === 'ProductCategory')
              .flatMap(({ rows }) => rows)
              .map((row) => [row['Id'], row['ParentCategoryId']]),
          );
          expect(parentOf).toEqual(
            new Map([
              ['ProductCategory:Tools', 'ProductCategory:Hardware'],
              ['ProductCategory:Hardware', 'ProductCategory:Everything'],
            ]),
          );
          expect(summary.errors).toEqual([]);
        });

        it('says so in a dry run, level by level', async () => {
          const { orgDeps, inserted } = fakeOrgs(tree(), fields);

          const summary = await new ForgeExecutor(orgDeps).execute(
            walked(),
            'src',
            'tgt',
            onProgress,
            { ...rooted, dryRun: true },
          );

          expect(inserted).toEqual({});
          expect(
            progressEvents
              .filter((e) => e.objectName === 'ProductCategory')
              .map((e) => e.message)
              .filter((m) => m.startsWith('[dry-run]')),
          ).toEqual([
            '[dry-run] ProductCategory: 1 record(s) would be inserted',
            '[dry-run] ProductCategory: 1 more record(s) would be inserted, named by records read after the catalog',
            '[dry-run] ProductCategory: 1 more record(s) would be inserted, named by its own records read before them',
          ]);
          expect(summary.readByObject).toContainEqual({
            objectApiName: 'ProductCategory',
            read: 3,
          });
        });
      });
    });

    describe('the catalog a clone prices from', () => {
      const OPPORTUNITY = '006000000000001AAA';
      const OTHER_OPPORTUNITY = '006000000000002AAA';
      const STANDARD_BOOK = '01s000000000001AAA';
      const CUSTOM_BOOK = '01s000000000002AAA';
      const QUOTE_BOOK = '01s000000000003AAA';
      const BOOKS = { standard: [STANDARD_BOOK, 1], custom: [CUSTOM_BOOK, 2] } as const;
      const product = (n: number): string => `01t00000000000${n}AAA`;
      const price = (book: keyof typeof BOOKS, n: number): string =>
        `01u0000000000${BOOKS[book][1]}${n}AAA`;
      /** A price of widget `n` in `book`, named after both. */
      const priceRow = (book: keyof typeof BOOKS, n: number, unitPrice: string): FakeRow => ({
        Id: price(book, n),
        Name: `Widget ${n} ${book}`,
        Pricebook2Id: BOOKS[book][0],
        Product2Id: product(n),
        UnitPrice: unitPrice,
      });
      /** Six widgets, each priced in the standard book and in the custom one. */
      const catalogTables = (): Record<string, FakeRow[]> => ({
        Pricebook2: [
          { Id: STANDARD_BOOK, Name: 'Standard', IsStandard: true },
          { Id: CUSTOM_BOOK, Name: 'Custom', IsStandard: false },
          { Id: QUOTE_BOOK, Name: 'Quotes', IsStandard: false },
        ],
        Product2: [1, 2, 3, 4, 5, 6].map((n) => ({ Id: product(n), Name: `Widget ${n}` })),
        PricebookEntry: [1, 2, 3, 4, 5, 6].flatMap((n) => [
          priceRow('standard', n, '10'),
          priceRow('custom', n, '8'),
        ]),
      });
      const catalogFields: Record<string, FieldInfo[]> = {
        Pricebook2: [idField, text('Name'), { ...text('IsStandard'), createable: false }],
        Product2: [idField, text('Name')],
        PricebookEntry: [
          idField,
          text('Name'),
          lookup('Pricebook2Id', 'Pricebook2', true),
          lookup('Product2Id', 'Product2', true),
          text('UnitPrice'),
        ],
      };

      it('reads the prices its line items use and their standard prices, not the whole price book', async () => {
        // The opportunity's price book holds six prices and its line items
        // use three. Price book entries come before line items in
        // parents-first order, so they used to be read under the price books
        // in scope — the opportunity's, and the standard one matched for the
        // standard prices — and run between two sandboxes, three line items
        // brought 171 prices and all 146 products.
        const { orgDeps, inserted } = fakeOrgs(
          {
            ...catalogTables(),
            Opportunity: [
              { Id: OPPORTUNITY, Name: 'Deal', Pricebook2Id: CUSTOM_BOOK },
              { Id: OTHER_OPPORTUNITY, Name: 'Other deal', Pricebook2Id: CUSTOM_BOOK },
            ],
            OpportunityLineItem: [
              ...[1, 2, 3].map((n) => ({
                Id: `00k00000000000${n}AAA`,
                OpportunityId: OPPORTUNITY,
                PricebookEntryId: price('custom', n),
                Product2Id: product(n),
                Quantity: String(n),
              })),
              {
                Id: '00k000000000004AAA',
                OpportunityId: OTHER_OPPORTUNITY,
                PricebookEntryId: price('custom', 4),
                Product2Id: product(4),
                Quantity: '4',
              },
            ],
          },
          {
            ...catalogFields,
            Opportunity: [idField, text('Name'), lookup('Pricebook2Id', 'Pricebook2')],
            OpportunityLineItem: [
              idField,
              lookup('OpportunityId', 'Opportunity', true),
              // Nullable in the describe, required by the platform.
              lookup('PricebookEntryId', 'PricebookEntry'),
              lookup('Product2Id', 'Product2'),
              text('Quantity'),
            ],
          },
        );
        const read = recordReads(orgDeps);
        // The graph discovery builds two levels around an opportunity: the
        // price book entry sits at the edge of it, its own lookups unwalked.
        const graph = makeGraph(
          [
            makeNode('Opportunity'),
            makeNode('Pricebook2'),
            makeNode('Product2'),
            makeNode('OpportunityLineItem'),
            makeNode('PricebookEntry'),
          ],
          [
            edge('Pricebook2', 'Opportunity'),
            edge('Opportunity', 'OpportunityLineItem'),
            { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
            edge('Product2', 'OpportunityLineItem'),
            edge('Pricebook2', 'PricebookEntry'),
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        expect(read['PricebookEntry']).toEqual(
          new Set([1, 2, 3].flatMap((n) => [price('custom', n), price('standard', n)])),
        );
        expect(read['Product2']).toEqual(new Set([1, 2, 3].map(product)));
        // Products, then the standard prices, then the custom ones, then the
        // line items that point at them — and the opportunity after the price
        // book it names.
        expect(Object.keys(inserted)).toEqual([
          'Pricebook2',
          'Product2',
          'Opportunity',
          'PricebookEntry',
          'OpportunityLineItem',
        ]);
        expect(inserted['Product2'].map((r) => r['Name'])).toEqual([
          'Widget 1',
          'Widget 2',
          'Widget 3',
        ]);
        expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
          'Widget 1 standard',
          'Widget 2 standard',
          'Widget 3 standard',
          'Widget 1 custom',
          'Widget 2 custom',
          'Widget 3 custom',
        ]);
        expect(inserted['PricebookEntry'].slice(3).map((r) => r['Pricebook2Id'])).toEqual([
          'Pricebook2:Custom',
          'Pricebook2:Custom',
          'Pricebook2:Custom',
        ]);
        // The standard book is matched, never cloned.
        expect(inserted['Pricebook2'].map((r) => r['Name'])).toEqual(['Custom']);
        expect(inserted['OpportunityLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
          'PricebookEntry:Widget 1 custom',
          'PricebookEntry:Widget 2 custom',
          'PricebookEntry:Widget 3 custom',
        ]);
        expect(summary.errors).toEqual([]);
      });

      describe('an opportunity in a currency the target does not hold active', () => {
        /** A price of widget `n` in `book` and `currency`, named after all three. */
        const pricedIn = (
          book: keyof typeof BOOKS,
          n: number,
          currency: 'USD' | 'GBP' | 'EUR',
          unitPrice: string,
        ): FakeRow => ({
          Id: `01u000000000${BOOKS[book][1]}${n}${{ USD: 1, GBP: 2, EUR: 3 }[currency]}AAA`,
          Name: `Widget ${n} ${book} ${currency}`,
          Pricebook2Id: BOOKS[book][0],
          Product2Id: product(n),
          UnitPrice: unitPrice,
          CurrencyIsoCode: currency,
          IsActive: true,
        });
        const currency: FieldInfo = { ...text('CurrencyIsoCode'), type: 'picklist' };
        const amount = (name: string): FieldInfo => ({ ...text(name), type: 'currency', scale: 2 });
        /**
         * Two widgets priced in both books in USD and GBP, and a GBP
         * opportunity of the custom book whose two line items use its GBP
         * prices. The source holds USD as its corporate currency and GBP at
         * 0.79; the target USD alone — and, with `euros`, both EUR, the
         * source at 0.92 and the target at 0.90. With `ordered`, an order of
         * the opportunity in GBP, whose one item uses widget 1's GBP price;
         * `adjust` changes the tables before the orgs hold them.
         */
        function gbpDeal(
          prices: FakeRow[],
          euros = false,
          quoted = false,
          ordered = false,
          adjust?: (tables: Record<string, FakeRow[]>) => void,
        ) {
          const order: Record<string, FakeRow[]> = ordered
            ? {
                Order: [
                  {
                    Id: '801000000000001AAA',
                    Name: 'Order',
                    Opportunity__c: OPPORTUNITY,
                    Pricebook2Id: CUSTOM_BOOK,
                    CurrencyIsoCode: 'GBP',
                  },
                ],
                OrderItem: [
                  {
                    Id: '802000000000001AAA',
                    OrderId: '801000000000001AAA',
                    PricebookEntryId: '01u000000000212AAA',
                    Product2Id: product(1),
                    Quantity: '3',
                    UnitPrice: '7.9',
                    CurrencyIsoCode: 'GBP',
                  },
                ],
              }
            : {};
          const quote: Record<string, FakeRow[]> = quoted
            ? {
                Quote: [
                  {
                    Id: '0Q0000000000001AAA',
                    Name: 'Quote',
                    OpportunityId: OPPORTUNITY,
                    Pricebook2Id: CUSTOM_BOOK,
                    CurrencyIsoCode: 'GBP',
                  },
                ],
                QuoteLineItem: [
                  {
                    Id: '0QL000000000001AAA',
                    QuoteId: '0Q0000000000001AAA',
                    PricebookEntryId: '01u000000000212AAA',
                    Product2Id: product(1),
                    Quantity: '4',
                    UnitPrice: '7.9',
                    CurrencyIsoCode: 'GBP',
                  },
                ],
              }
            : {};
          const tables: Record<string, FakeRow[]> = {
            ...quote,
            ...order,
            ...catalogTables(),
            PricebookEntry: prices,
            Opportunity: [
              {
                Id: OPPORTUNITY,
                Name: 'Deal',
                Pricebook2Id: CUSTOM_BOOK,
                CurrencyIsoCode: 'GBP',
                Amount: '15.8',
              },
            ],
            OpportunityLineItem: [1, 2].map((n) => ({
              Id: `00k00000000000${n}AAA`,
              OpportunityId: OPPORTUNITY,
              PricebookEntryId: `01u0000000002${n}2AAA`,
              Product2Id: product(n),
              Quantity: '1',
              UnitPrice: '7.9',
              CurrencyIsoCode: 'GBP',
            })),
          };
          adjust?.(tables);
          const orgs = fakeOrgs(tables, {
            ...catalogFields,
            PricebookEntry: [
              ...catalogFields.PricebookEntry.filter((f) => f.name !== 'UnitPrice'),
              amount('UnitPrice'),
              currency,
              text('IsActive'),
            ],
            Opportunity: [
              idField,
              text('Name'),
              lookup('Pricebook2Id', 'Pricebook2'),
              currency,
              amount('Amount'),
            ],
            OpportunityLineItem: [
              idField,
              lookup('OpportunityId', 'Opportunity', true),
              lookup('PricebookEntryId', 'PricebookEntry'),
              lookup('Product2Id', 'Product2'),
              text('Quantity'),
              amount('UnitPrice'),
              // The platform gives a line its opportunity's currency.
              { ...currency, createable: false },
            ],
            // A quote's describe calls its currency createable; its line's not.
            Quote: [
              idField,
              text('Name'),
              lookup('OpportunityId', 'Opportunity', true),
              lookup('Pricebook2Id', 'Pricebook2'),
              currency,
            ],
            QuoteLineItem: [
              idField,
              lookup('QuoteId', 'Quote', true),
              lookup('PricebookEntryId', 'PricebookEntry'),
              lookup('Product2Id', 'Product2'),
              text('Quantity'),
              amount('UnitPrice'),
              { ...currency, createable: false },
            ],
            Order: [
              idField,
              text('Name'),
              lookup('Opportunity__c', 'Opportunity'),
              lookup('Pricebook2Id', 'Pricebook2'),
              currency,
            ],
            OrderItem: [
              idField,
              lookup('OrderId', 'Order', true),
              lookup('PricebookEntryId', 'PricebookEntry'),
              lookup('Product2Id', 'Product2'),
              text('Quantity'),
              amount('UnitPrice'),
              { ...currency, createable: false },
            ],
          });
          const read = orgs.orgDeps.queryRecords;
          orgs.orgDeps.queryRecords = async (org, soql, onTruncated) => {
            if (soql.includes('FROM CurrencyType')) {
              const inEuros = (rate: number) =>
                euros ? [{ IsoCode: 'EUR', ConversionRate: rate, IsActive: true }] : [];
              return org === 'src'
                ? [
                    { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
                    { IsoCode: 'GBP', ConversionRate: 0.79, IsActive: true, IsCorporate: false },
                    ...inEuros(0.92),
                  ]
                : [
                    { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
                    ...inEuros(0.9),
                  ];
            }
            if (soql.includes('FROM EntityDefinition')) return [];
            // A run of whole tables reads each table whole.
            const whole = /^SELECT .+? FROM (\w+)(?: LIMIT \d+)?$/.exec(soql);
            if (whole) return (tables[whole[1]] ?? []).map((row) => ({ ...row }));
            return read(org, soql, onTruncated);
          };
          return orgs;
        }
        const graph = (): ForgeGraph =>
          makeGraph(
            [
              makeNode('Opportunity'),
              makeNode('Pricebook2'),
              makeNode('Product2'),
              makeNode('OpportunityLineItem'),
              makeNode('PricebookEntry'),
            ],
            [
              edge('Pricebook2', 'Opportunity'),
              edge('Opportunity', 'OpportunityLineItem'),
              { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
              edge('Product2', 'OpportunityLineItem'),
              edge('Pricebook2', 'PricebookEntry'),
            ],
          );
        const bothCurrencies = (): FakeRow[] =>
          [1, 2].flatMap((n) => [
            pricedIn('standard', n, 'USD', '10'),
            pricedIn('standard', n, 'GBP', '7.9'),
            pricedIn('custom', n, 'USD', '9'),
            pricedIn('custom', n, 'GBP', '7.9'),
          ]);

        it("writes its line items in its new currency, their prices converted as its amount was, each on the source's own price in that currency", async () => {
          // Written as read, the lines of a 15.80 GBP opportunity kept their
          // GBP prices in a USD one; and their GBP prices, put in USD, were
          // the product's USD price twice in the book.
          const { orgDeps, inserted } = gbpDeal(bothCurrencies());

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
          );

          expect(inserted['Opportunity']).toEqual([
            expect.objectContaining({ CurrencyIsoCode: 'USD', Amount: 20 }),
          ]);
          expect(
            inserted['PricebookEntry'].map((r) => [
              r['Name'],
              r['CurrencyIsoCode'],
              r['UnitPrice'],
            ]),
          ).toEqual([
            ['Widget 1 standard USD', 'USD', '10'],
            ['Widget 2 standard USD', 'USD', '10'],
            ['Widget 1 custom USD', 'USD', '9'],
            ['Widget 2 custom USD', 'USD', '9'],
          ]);
          expect(
            inserted['OpportunityLineItem'].map((r) => [
              r['PricebookEntryId'],
              r['UnitPrice'],
              r['CurrencyIsoCode'],
            ]),
          ).toEqual([
            ['PricebookEntry:Widget 1 custom USD', 10, undefined],
            ['PricebookEntry:Widget 2 custom USD', 10, undefined],
          ]);
          expect(summary.currenciesReplaced).toContainEqual({
            objectApiName: 'OpportunityLineItem',
            from: 'GBP',
            to: 'USD',
            chosenBy: 'parent',
            rows: 2,
            fields: ['UnitPrice'],
          });
          // Said on the line the object ends on, which the command line prints.
          expect(
            progressEvents
              .filter((e) => e.objectName === 'PricebookEntry' && e.status === 'done')
              .map((e) => e.message),
          ).toEqual([
            expect.stringContaining(
              ", 4 GBP → USD: price(s) in a currency the target does not hold active replaced by the source's " +
                'own price in the currency written, for the same product and price book',
            ),
          ]);
          // The prices written in their place are the run's to take back: a
          // removal kept them when they read as records the target held.
          expect(summary.existingSourceIds.filter((id) => id.startsWith('01u'))).toEqual([]);
          expect(
            summary.createdByObject.find((c) => c.objectApiName === 'PricebookEntry')?.sourceIds,
          ).toHaveLength(4);
          expect(summary.errors).toEqual([]);
        });

        it('tells its gate its rows make it read both orgs’ currencies, priced no less than the target counts of them, on a dry run too', async () => {
          // Read once past the gate that prices the run, they were in no
          // price: its `CurrencyType`, its currency settings, a Tooling
          // query the org counts twice, and its dated rates. A run that has
          // prices reads them before its gate, which counts what it sent.
          const run = async (of: ForgeGraph, dryRun: boolean) => {
            const { orgDeps } = gbpDeal(bothCurrencies());
            const read = orgDeps.queryRecords;
            const boundaries: ForgeWriteBoundary[] = [];
            const counted = { before: 0, past: 0 };
            const ofTheTarget = (org: string, soql: string, requests: number): void => {
              if (org !== 'tgt') return;
              if (!/ FROM (CurrencyType|CurrencySettings|DatedConversionRate)/.test(soql)) return;
              counted[boundaries.length === 0 ? 'before' : 'past'] += requests;
            };
            orgDeps.queryRecords = async (org, soql, onTruncated) => {
              ofTheTarget(org, soql, 1);
              return soql.includes('FROM DatedConversionRate') ? [] : read(org, soql, onTruncated);
            };
            orgDeps.queryTooling = async (org, soql) => {
              ofTheTarget(org, soql, 2);
              return soql.includes('FROM CurrencySettings')
                ? [{ Metadata: { enableCurrencyEffectiveDates: true } }]
                : [];
            };
            await new ForgeExecutor(orgDeps).execute(of, 'src', 'tgt', onProgress, {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              dryRun,
              beforeWrite: async (boundary) => void boundaries.push(boundary),
            });
            const plan = writePlanOf(boundaries[0]?.objects ?? []);
            const unmarked = {
              ...plan,
              objects: plan.objects.map((object) => ({ ...object, currencies: undefined })),
            };
            const priced =
              forgeRequestPartsOf({ plan }).run - forgeRequestPartsOf({ plan: unmarked }).run;
            return { priced, ...counted };
          };

          for (const dryRun of [false, true]) {
            const { priced, before, past } = await run(
              makeGraph([makeNode('Opportunity')]),
              dryRun,
            );
            expect({ before, past }).toEqual({ before: 0, past: 1 + 2 + 1 });
            expect(priced).toBeGreaterThanOrEqual(past);
            // The prices its products name: read before the gate, priced as sent.
            expect(await run(graph(), dryRun)).toEqual({ priced: 0, before: 4, past: 0 });
          }
        });

        it('writes a price the source holds in no other currency converted, and says so', async () => {
          const { orgDeps, inserted } = gbpDeal(
            bothCurrencies().filter((row) => row['Name'] !== 'Widget 2 custom USD'),
          );

          await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
          });

          expect(
            inserted['PricebookEntry'].map((r) => [
              r['Name'],
              r['CurrencyIsoCode'],
              r['UnitPrice'],
            ]),
          ).toContainEqual(['Widget 2 custom GBP', 'USD', 10]);
          expect(inserted['OpportunityLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
            'PricebookEntry:Widget 1 custom USD',
            'PricebookEntry:Widget 2 custom GBP',
          ]);
          expect(
            progressEvents.filter((e) => e.objectName === 'PricebookEntry').map((e) => e.message),
          ).toContainEqual(
            expect.stringContaining(
              '1 GBP → USD: no price in the currency written in the source for the same product ' +
                "and price book, written in it at the amount converted at the source's rates",
            ),
          );
        });

        it('writes the prices of an opportunity a decision sends in another currency in that currency, so that the target takes its lines', async () => {
          // Run between two scratch orgs, a GBP opportunity the user mapped to
          // EUR went in EUR and its prices in USD, the target's corporate
          // currency: both its lines were refused, FIELD_INTEGRITY_EXCEPTION,
          // pricebook entry currency code does not match opportunity currency
          // code. Widget 1 is priced in EUR in the source, widget 2 is not.
          const prices = (['standard', 'custom'] as const).flatMap((book) => [
            pricedIn(book, 1, 'USD', book === 'standard' ? '10' : '9'),
            pricedIn(book, 1, 'EUR', book === 'standard' ? '9.2' : '8.28'),
            pricedIn(book, 1, 'GBP', '7.9'),
            pricedIn(book, 2, 'USD', book === 'standard' ? '10' : '9'),
            pricedIn(book, 2, 'GBP', '7.9'),
          ]);
          const { orgDeps, inserted } = gbpDeal(prices, true);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              decisions: {
                picklistValueMappings: [
                  { object: 'Opportunity', field: 'CurrencyIsoCode', from: 'GBP', to: 'EUR' },
                ],
              },
            },
          );

          expect(inserted['Opportunity']).toEqual([
            expect.objectContaining({ CurrencyIsoCode: 'EUR', Amount: 18 }),
          ]);
          const written = new Map(
            inserted['PricebookEntry'].map((r) => [`PricebookEntry:${String(r['Name'])}`, r]),
          );
          // Each line on a price in its opportunity's currency: the source's
          // own for widget 1, widget 2's own GBP price converted for widget 2.
          expect(
            inserted['OpportunityLineItem'].map((r) => [
              r['PricebookEntryId'],
              written.get(String(r['PricebookEntryId']))?.['CurrencyIsoCode'],
              r['UnitPrice'],
            ]),
          ).toEqual([
            ['PricebookEntry:Widget 1 custom EUR', 'EUR', 9],
            ['PricebookEntry:Widget 2 custom GBP', 'EUR', 9],
          ]);
          // And the standard price each custom one needs, in the same currency.
          expect(
            inserted['PricebookEntry']
              .map(
                (r) =>
                  `${String(r['Name'])}: ${String(r['CurrencyIsoCode'])} ${String(r['UnitPrice'])}`,
              )
              .sort(),
          ).toEqual([
            'Widget 1 custom EUR: EUR 8.28',
            'Widget 1 standard EUR: EUR 9.2',
            'Widget 2 custom GBP: EUR 9',
            'Widget 2 standard GBP: EUR 9',
          ]);
          expect(summary.currenciesReplaced).toContainEqual({
            objectApiName: 'PricebookEntry',
            from: 'GBP',
            to: 'EUR',
            chosenBy: 'lines',
            rows: 2,
            fields: ['UnitPrice'],
            atTargetRate: true,
          });
          const [line] = progressEvents
            .filter((e) => e.objectName === 'PricebookEntry' && e.status === 'done')
            .map((e) => e.message);
          expect(line).toContain(
            "2 GBP → EUR: price(s) replaced by the source's own price in the currency of the " +
              'record their lines belong to, for the same product and price book',
          );
          expect(line).toContain(
            '2 GBP → EUR: no price in the currency of the record their lines belong to in the ' +
              'source for the same product and price book, written in it at its amount converted',
          );
          expect(line).not.toContain('USD');
          expect(summary.errors).toEqual([]);
        });

        it('counts at its gate the prices it may read as it writes them, a price wanted in two currencies among them', async () => {
          // Read as the prices are written, once the records their lines
          // belong to are in: widget 1's GBP price, wanted in EUR by the
          // opportunity a decision sends there and in USD by its order, went
          // in both, the source's own in each. Counted before them, the gate
          // said fewer records than the run wrote: 13 against 17, live.
          const prices = (['standard', 'custom'] as const).flatMap((book) => [
            pricedIn(book, 1, 'USD', book === 'standard' ? '10' : '9'),
            pricedIn(book, 1, 'EUR', book === 'standard' ? '9.2' : '8.28'),
            pricedIn(book, 1, 'GBP', '7.9'),
            pricedIn(book, 2, 'USD', book === 'standard' ? '10' : '9'),
            pricedIn(book, 2, 'GBP', '7.9'),
          ]);
          const { orgDeps, inserted } = gbpDeal(prices, true, false, true);
          const lines = graph();
          const ordered: ForgeGraph = {
            ...lines,
            nodes: [...lines.nodes, makeNode('Order'), makeNode('OrderItem')],
            edges: [
              ...lines.edges,
              edge('Opportunity', 'Order'),
              edge('Pricebook2', 'Order'),
              edge('Order', 'OrderItem'),
              { ...edge('PricebookEntry', 'OrderItem'), required: true },
              edge('Product2', 'OrderItem'),
            ],
          };
          const boundaries: ForgeWriteBoundary[] = [];

          await new ForgeExecutor(orgDeps).execute(ordered, 'src', 'tgt', onProgress, {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
            decisions: {
              picklistValueMappings: [
                { object: 'Opportunity', field: 'CurrencyIsoCode', from: 'GBP', to: 'EUR' },
              ],
            },
            beforeWrite: async (boundary) => {
              boundaries.push(boundary);
            },
          });

          // Widget 1's own EUR and USD prices both went, its GBP one standing
          // for the first: more prices than were read.
          expect(
            inserted['PricebookEntry']
              .map((r) => `${String(r['Name'])}: ${String(r['CurrencyIsoCode'])}`)
              .sort(),
          ).toEqual([
            'Widget 1 custom EUR: EUR',
            'Widget 1 custom USD: USD',
            'Widget 1 standard EUR: EUR',
            'Widget 1 standard USD: USD',
            'Widget 2 custom GBP: EUR',
            'Widget 2 standard GBP: EUR',
          ]);
          expect(inserted['OrderItem']).toEqual([
            expect.objectContaining({ PricebookEntryId: 'PricebookEntry:Widget 1 custom USD' }),
          ]);
          const [boundary] = boundaries;
          const prices_ = boundary.objects.find((o) => o.objectApiName === 'PricebookEntry');
          expect(prices_?.rows).toHaveLength(4);
          const plan = writePlanOf(boundary.objects);
          const counted = plan.objects.find((o) => o.objectApiName === 'PricebookEntry');
          expect(counted?.rows).toBeGreaterThanOrEqual(inserted['PricebookEntry'].length);
          expect(counted?.mayAdd).toBe((counted?.rows ?? 0) - 4);
          expect(plan.totalRows).toBeGreaterThanOrEqual(
            Object.values(inserted).reduce((sum, rows) => sum + rows.length, 0),
          );
        });

        it('reads no price as it writes the prices that its gate did not count', async () => {
          // Whatever the gate's count missed — here a line read in EUR whose
          // opportunity, read in GBP, goes in USD — the write reads no price
          // besides: the gate's count is the most the run writes, and the
          // line that wanted another is said on the prices' line.
          const prices = (['standard', 'custom'] as const).flatMap((book) => [
            pricedIn(book, 1, 'USD', book === 'standard' ? '10' : '9'),
            pricedIn(book, 1, 'EUR', book === 'standard' ? '9.2' : '8.28'),
          ]);
          const inEuros = pricedIn('custom', 1, 'EUR', '8.28')['Id'];
          const { orgDeps, inserted } = gbpDeal(prices, true, false, true, (tables) => {
            tables['OpportunityLineItem'] = [
              {
                Id: '00k000000000001AAA',
                OpportunityId: OPPORTUNITY,
                PricebookEntryId: inEuros,
                Product2Id: product(1),
                Quantity: '1',
                UnitPrice: '8.28',
                CurrencyIsoCode: 'EUR',
              },
            ];
            tables['Order'][0]['CurrencyIsoCode'] = 'EUR';
            tables['OrderItem'][0]['PricebookEntryId'] = inEuros;
            tables['OrderItem'][0]['CurrencyIsoCode'] = 'EUR';
          });
          const lines = graph();
          const ordered: ForgeGraph = {
            ...lines,
            nodes: [...lines.nodes, makeNode('Order'), makeNode('OrderItem')],
            edges: [
              ...lines.edges,
              edge('Opportunity', 'Order'),
              edge('Pricebook2', 'Order'),
              edge('Order', 'OrderItem'),
              { ...edge('PricebookEntry', 'OrderItem'), required: true },
              edge('Product2', 'OrderItem'),
            ],
          };
          const boundaries: ForgeWriteBoundary[] = [];

          await new ForgeExecutor(orgDeps).execute(ordered, 'src', 'tgt', onProgress, {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
            beforeWrite: async (boundary) => {
              boundaries.push(boundary);
            },
          });

          const counted = writePlanOf(boundaries[0].objects).objects.find(
            (o) => o.objectApiName === 'PricebookEntry',
          );
          expect(counted).toMatchObject({ rows: 2 });
          expect(counted?.mayAdd).toBeUndefined();
          expect(inserted['PricebookEntry']).toHaveLength(2);
          expect(
            progressEvents
              .filter((e) => e.objectName === 'PricebookEntry' && e.status === 'done')
              .map((e) => e.message),
          ).toEqual([expect.stringContaining('the target refuses the lines of a record in it')]);
        });

        it('settles the prices once the opportunity has gone in, whatever order discovery met them in', async () => {
          // Met before the opportunity, the prices went first, when its
          // currency was not yet known.
          const prices = (['standard', 'custom'] as const).flatMap((book) => [
            pricedIn(book, 1, 'USD', book === 'standard' ? '10' : '9'),
            pricedIn(book, 1, 'EUR', book === 'standard' ? '9.2' : '8.28'),
            pricedIn(book, 1, 'GBP', '7.9'),
          ]);
          const { orgDeps, inserted } = gbpDeal(prices, true);
          const metFirst = graph();
          const pricesFirst: ForgeGraph = {
            ...metFirst,
            nodes: [...metFirst.nodes].reverse(),
            edges: [...metFirst.edges].reverse(),
          };

          await new ForgeExecutor(orgDeps).execute(pricesFirst, 'src', 'tgt', onProgress, {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
            decisions: {
              picklistValueMappings: [
                { object: 'Opportunity', field: 'CurrencyIsoCode', from: 'GBP', to: 'EUR' },
              ],
            },
          });

          const order = Object.keys(inserted);
          expect(order.indexOf('Opportunity')).toBeLessThan(order.indexOf('PricebookEntry'));
          expect(inserted['OpportunityLineItem'][0]).toMatchObject({
            PricebookEntryId: 'PricebookEntry:Widget 1 custom EUR',
          });
          expect(inserted['PricebookEntry'].map((r) => r['CurrencyIsoCode'])).toEqual([
            'EUR',
            'EUR',
          ]);
        });

        it("writes a quote in its opportunity's new currency and its lines on prices in it", async () => {
          // Run between two scratch orgs: sent in USD by its own rule while
          // its opportunity went in EUR, the quote went in EUR — the platform
          // gives a quote its opportunity's currency — and its lines, priced
          // in USD, were refused: "the price book entry currency code is
          // different than the one assigned to the Quote".
          const prices = (['standard', 'custom'] as const).flatMap((book) => [
            pricedIn(book, 1, 'USD', book === 'standard' ? '10' : '9'),
            pricedIn(book, 1, 'EUR', book === 'standard' ? '9.2' : '8.28'),
            pricedIn(book, 1, 'GBP', '7.9'),
          ]);
          const { orgDeps, inserted } = gbpDeal(prices, true, true);
          const lines = graph();
          const quoted = makeGraph(
            [...lines.nodes, makeNode('Quote'), makeNode('QuoteLineItem')],
            [
              ...lines.edges,
              { ...edge('Opportunity', 'Quote'), required: true },
              { ...edge('Quote', 'QuoteLineItem'), required: true },
              { ...edge('PricebookEntry', 'QuoteLineItem'), required: true },
            ],
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            quoted,
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              decisions: {
                picklistValueMappings: [
                  { object: 'Opportunity', field: 'CurrencyIsoCode', from: 'GBP', to: 'EUR' },
                ],
              },
            },
          );

          expect(inserted['Quote']).toEqual([expect.objectContaining({ CurrencyIsoCode: 'EUR' })]);
          expect(inserted['QuoteLineItem']).toEqual([
            expect.objectContaining({
              PricebookEntryId: 'PricebookEntry:Widget 1 custom EUR',
              UnitPrice: 9,
            }),
          ]);
          expect(summary.currenciesReplaced).toContainEqual(
            expect.objectContaining({ objectApiName: 'Quote', to: 'EUR', chosenBy: 'parent' }),
          );
          expect(inserted['PricebookEntry'].map((r) => r['CurrencyIsoCode'])).not.toContain('USD');
        });

        describe('advanced currency management, as the org’s currency settings say it', () => {
          /**
           * A GBP opportunity closing on 2026-03-31, in a source whose dated
           * rate of GBP is 0.75 from 2026-01-01, and whose user may not create a
           * dated rate; the source's settings answer through the Tooling API
           * when `tooling` is given.
           */
          async function cloneOne(tooling: boolean) {
            const { orgDeps, inserted } = fakeOrgs(
              {
                Opportunity: [
                  {
                    Id: OPPORTUNITY,
                    Name: 'Deal',
                    CurrencyIsoCode: 'GBP',
                    Amount: '75',
                    CloseDate: '2026-03-31',
                  },
                ],
              },
              {
                Opportunity: [idField, text('Name'), currency, amount('Amount'), text('CloseDate')],
              },
            );
            const read = orgDeps.queryRecords;
            orgDeps.queryRecords = async (org, soql, onTruncated) => {
              if (soql.includes('FROM CurrencyType')) {
                return [
                  { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
                  ...(org === 'src'
                    ? [{ IsoCode: 'GBP', ConversionRate: 0.79, IsActive: true }]
                    : []),
                ];
              }
              if (soql.includes('FROM EntityDefinition')) {
                return [{ RunningUserEntityAccess: { IsCreatable: false } }];
              }
              if (soql.includes('FROM DatedConversionRate')) {
                return [
                  {
                    IsoCode: 'GBP',
                    ConversionRate: 0.75,
                    StartDate: '2026-01-01',
                    NextStartDate: '9999-12-31',
                  },
                ];
              }
              return read(org, soql, onTruncated);
            };
            if (tooling) {
              orgDeps.queryTooling = async (org) => [
                { Metadata: { enableCurrencyEffectiveDates: org === 'src' } },
              ];
            }
            const summary = await new ForgeExecutor(orgDeps).execute(
              makeGraph([makeNode('Opportunity')], []),
              'src',
              'tgt',
              onProgress,
              { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
            );
            return { inserted, summary };
          }

          it('converts an opportunity at the dated rate of its close date, though the user may not create a dated rate', async () => {
            // Asked only whether the user may create one, a user the org does
            // not let manage currencies was told it was off, and the
            // opportunity went in at the rates of CurrencyType.
            const { inserted, summary } = await cloneOne(true);

            expect(inserted['Opportunity']).toEqual([
              expect.objectContaining({ CurrencyIsoCode: 'USD', Amount: 100 }),
            ]);
            expect(summary.currenciesReplaced).toEqual([
              expect.objectContaining({ objectApiName: 'Opportunity', datedBy: 'CloseDate' }),
            ]);
          });

          it('says the static rates converted it when neither the settings nor the user can say', async () => {
            const { inserted, summary } = await cloneOne(false);

            expect(inserted['Opportunity']).toEqual([
              expect.objectContaining({ CurrencyIsoCode: 'USD', Amount: 94.94 }),
            ]);
            expect(summary.currenciesReplaced).toEqual([
              expect.objectContaining({ datedUnconfirmed: 'CloseDate' }),
            ]);
          });
        });

        it('points a line of a run of whole tables at the price written in its opportunity’s currency', async () => {
          // Written as each table is read, the prices go before their lines
          // are read: a price in GBP goes in USD, and the line of an
          // opportunity sent in EUR is pointed at the source's own EUR price,
          // written with the rest of the table.
          const prices = (['standard', 'custom'] as const).flatMap((book) => [
            pricedIn(book, 1, 'USD', book === 'standard' ? '10' : '9'),
            pricedIn(book, 1, 'EUR', book === 'standard' ? '9.2' : '8.28'),
            pricedIn(book, 1, 'GBP', '7.9'),
          ]);
          const { orgDeps, inserted } = gbpDeal(prices, true);
          const lines = graph();

          await new ForgeExecutor(orgDeps).execute(lines, 'src', 'tgt', onProgress, {
            decisions: {
              picklistValueMappings: [
                { object: 'Opportunity', field: 'CurrencyIsoCode', from: 'GBP', to: 'EUR' },
              ],
            },
          });

          expect(Object.keys(inserted).indexOf('Opportunity')).toBeLessThan(
            Object.keys(inserted).indexOf('PricebookEntry'),
          );
          expect(inserted['OpportunityLineItem'][0]).toMatchObject({
            PricebookEntryId: 'PricebookEntry:Widget 1 custom EUR',
            UnitPrice: 9,
          });
        });
      });

      it('brings the price book of a price only a quote line points at', async () => {
        // A quote of the opportunity is priced from a book of its own. Its
        // line was held to the prices named so far — the one the
        // opportunity's line item uses — and left out without an error; the
        // price it uses, and that book, with it.
        const QUOTE = '0Q0000000000001AAA';
        const QUOTE_PRICE = '01u000000000035AAA';
        const LINE_ITEM = '00k000000000001AAA';
        const tables = catalogTables();
        tables['PricebookEntry'].push({
          Id: QUOTE_PRICE,
          Name: 'Widget 5 quotes',
          Pricebook2Id: QUOTE_BOOK,
          Product2Id: product(5),
          UnitPrice: '9',
        });
        const { orgDeps, inserted } = fakeOrgs(
          {
            ...tables,
            Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Pricebook2Id: CUSTOM_BOOK }],
            OpportunityLineItem: [
              {
                Id: LINE_ITEM,
                OpportunityId: OPPORTUNITY,
                PricebookEntryId: price('custom', 1),
                Product2Id: product(1),
                Quantity: '2',
              },
            ],
            Quote: [
              {
                Id: QUOTE,
                Name: 'Offer',
                OpportunityId: OPPORTUNITY,
                Pricebook2Id: QUOTE_BOOK,
              },
            ],
            QuoteLineItem: [
              {
                Id: '0QL000000000001AAA',
                QuoteId: QUOTE,
                OpportunityLineItemId: null,
                PricebookEntryId: QUOTE_PRICE,
                Product2Id: product(5),
                Quantity: '1',
              },
            ],
          },
          {
            ...catalogFields,
            Opportunity: [idField, text('Name'), lookup('Pricebook2Id', 'Pricebook2')],
            OpportunityLineItem: [
              idField,
              lookup('OpportunityId', 'Opportunity', true),
              lookup('PricebookEntryId', 'PricebookEntry'),
              lookup('Product2Id', 'Product2'),
              text('Quantity'),
            ],
            Quote: [
              idField,
              text('Name'),
              lookup('OpportunityId', 'Opportunity'),
              lookup('Pricebook2Id', 'Pricebook2'),
            ],
            QuoteLineItem: [
              idField,
              lookup('QuoteId', 'Quote', true),
              lookup('OpportunityLineItemId', 'OpportunityLineItem'),
              lookup('PricebookEntryId', 'PricebookEntry', true),
              lookup('Product2Id', 'Product2', true),
              text('Quantity'),
            ],
          },
        );
        const read = recordReads(orgDeps);
        const graph = makeGraph(
          [
            makeNode('Opportunity'),
            makeNode('Pricebook2'),
            makeNode('Quote'),
            makeNode('Product2'),
            makeNode('OpportunityLineItem'),
            makeNode('QuoteLineItem'),
            makeNode('PricebookEntry'),
          ],
          [
            edge('Pricebook2', 'Opportunity'),
            edge('Opportunity', 'Quote'),
            edge('Pricebook2', 'Quote'),
            edge('Opportunity', 'OpportunityLineItem'),
            { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
            edge('Product2', 'OpportunityLineItem'),
            edge('OpportunityLineItem', 'QuoteLineItem'),
            { ...edge('Quote', 'QuoteLineItem'), required: true },
            { ...edge('PricebookEntry', 'QuoteLineItem'), required: true },
            { ...edge('Product2', 'QuoteLineItem'), required: true },
            { ...edge('Pricebook2', 'PricebookEntry'), required: true },
            { ...edge('Product2', 'PricebookEntry'), required: true },
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        expect(read['PricebookEntry']).toEqual(
          new Set([price('custom', 1), QUOTE_PRICE, price('standard', 1), price('standard', 5)]),
        );
        expect(inserted['Pricebook2'].map((r) => r['Name'])).toEqual(['Custom', 'Quotes']);
        expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
          'Widget 1 standard',
          'Widget 5 standard',
          'Widget 1 custom',
          'Widget 5 quotes',
        ]);
        expect(inserted['QuoteLineItem']).toEqual([
          {
            QuoteId: 'Quote:Offer',
            PricebookEntryId: 'PricebookEntry:Widget 5 quotes',
            Product2Id: 'Product2:Widget 5',
            Quantity: '1',
          },
        ]);
        expect(summary.errors).toEqual([]);
      });

      describe('a record put off until the first pass is done', () => {
        // The asset a line renews sits at the edge of the graph: a parent of
        // the line, so its turn comes before it, when nothing read names it
        // yet. It is put off, and asked again once the first pass is done —
        // after the catalog, which read by what had been named so far left
        // out the product the asset was sold as, and the price it was sold at.
        // Each product is based on a classification, which nothing but the
        // products names: put off as well, and read after them.
        const ASSET = '02i000000000001AAA';
        const OLD_PRICE = '01u000000000036AAA';
        const HARDWARE = '11B000000000001AAA';
        const LEGACY = '11B000000000002AAA';

        function assetOrgs() {
          const tables = catalogTables();
          tables['Product2'] = tables['Product2'].map((row) => ({
            ...row,
            BasedOnId: row['Id'] === product(6) ? LEGACY : HARDWARE,
          }));
          // Widget 6's old price, in a book nothing else in the clone uses.
          tables['PricebookEntry'].push({
            Id: OLD_PRICE,
            Name: 'Widget 6 quotes',
            Pricebook2Id: QUOTE_BOOK,
            Product2Id: product(6),
            UnitPrice: '12',
          });
          return fakeOrgs(
            {
              ...tables,
              Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Pricebook2Id: CUSTOM_BOOK }],
              OpportunityLineItem: [
                {
                  Id: '00k000000000001AAA',
                  OpportunityId: OPPORTUNITY,
                  PricebookEntryId: price('custom', 1),
                  Product2Id: product(1),
                  Renewed_Asset__c: ASSET,
                  Quantity: '1',
                },
              ],
              Asset: [
                {
                  Id: ASSET,
                  Name: 'Installed widget',
                  Product2Id: product(6),
                  Sold_At__c: OLD_PRICE,
                },
              ],
              ProductClassification: [
                { Id: HARDWARE, Name: 'Hardware' },
                { Id: LEGACY, Name: 'Legacy' },
                { Id: '11B000000000003AAA', Name: 'Services' },
              ],
            },
            {
              ...catalogFields,
              Product2: [
                ...catalogFields['Product2'],
                lookup('BasedOnId', 'ProductClassification'),
              ],
              ProductClassification: [idField, text('Name')],
              Opportunity: [idField, text('Name'), lookup('Pricebook2Id', 'Pricebook2')],
              OpportunityLineItem: [
                idField,
                lookup('OpportunityId', 'Opportunity', true),
                lookup('PricebookEntryId', 'PricebookEntry'),
                lookup('Product2Id', 'Product2'),
                lookup('Renewed_Asset__c', 'Asset'),
                text('Quantity'),
              ],
              Asset: [
                idField,
                text('Name'),
                lookup('Product2Id', 'Product2'),
                lookup('Sold_At__c', 'PricebookEntry'),
              ],
            },
          );
        }

        /** Two levels around the opportunity; the asset's and the product's lookups are walked. */
        function assetGraph(): ForgeGraph {
          return makeGraph(
            [
              makeNode('Opportunity'),
              makeNode('Pricebook2'),
              makeNode('ProductClassification'),
              makeNode('Product2'),
              makeNode('PricebookEntry'),
              makeNode('Asset'),
              makeNode('OpportunityLineItem'),
            ],
            [
              edge('Pricebook2', 'Opportunity'),
              edge('ProductClassification', 'Product2'),
              edge('Product2', 'Asset'),
              edge('PricebookEntry', 'Asset'),
              edge('Opportunity', 'OpportunityLineItem'),
              edge('Asset', 'OpportunityLineItem'),
              { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
              edge('Product2', 'OpportunityLineItem'),
              { ...edge('Pricebook2', 'PricebookEntry'), required: true },
              { ...edge('Product2', 'PricebookEntry'), required: true },
            ],
          );
        }

        it('reads the catalog after it, for the product and the price only it names', async () => {
          const { orgDeps, inserted, updated } = assetOrgs();
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            assetGraph(),
            'src',
            'tgt',
            onProgress,
            { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
          );

          expect(read['Product2']).toEqual(new Set([product(1), product(6)]));
          expect(read['PricebookEntry']).toEqual(
            new Set([price('custom', 1), price('standard', 1), OLD_PRICE, price('standard', 6)]),
          );
          expect(inserted['Product2'].map((r) => r['Name'])).toEqual(['Widget 1', 'Widget 6']);
          expect(inserted['Pricebook2'].map((r) => r['Name'])).toEqual(['Custom', 'Quotes']);
          expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
            'Widget 1 standard',
            'Widget 6 standard',
            'Widget 1 custom',
            'Widget 6 quotes',
          ]);
          expect(inserted['Asset']).toEqual([
            {
              Name: 'Installed widget',
              Product2Id: 'Product2:Widget 6',
              Sold_At__c: 'PricebookEntry:Widget 6 quotes',
            },
          ]);
          expect(updated).toEqual([]);
          expect(summary.errors).toEqual([]);
        });

        it('still reads after the catalog what its rows name, the classification of that product among them', async () => {
          const { orgDeps, inserted } = assetOrgs();
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            assetGraph(),
            'src',
            'tgt',
            onProgress,
            { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
          );

          expect(read['ProductClassification']).toEqual(new Set([HARDWARE, LEGACY]));
          expect(inserted['ProductClassification'].map((r) => r['Name'])).toEqual([
            'Hardware',
            'Legacy',
          ]);
          expect(inserted['Product2']).toEqual([
            { Name: 'Widget 1', BasedOnId: 'ProductClassification:Hardware' },
            { Name: 'Widget 6', BasedOnId: 'ProductClassification:Legacy' },
          ]);
          expect(summary.errors).toEqual([]);
        });

        describe('a record under a classification that names a product', () => {
          // A classification is read by what the products name, after the
          // catalog, and so is every row under it. The default product of a
          // hardware classification is one no line sells: the catalog had
          // been read by then, and the row went to the target without it.
          const HARDWARE_DEFAULT = 'a0C000000000001AAA';

          /** The asset's org, with a default product for each classification. */
          function defaultsOrgs(defaults: FakeRow[]) {
            const orgs = assetOrgs();
            const tables: Record<string, FakeRow[]> = { Classification_Default__c: defaults };
            const fields: Record<string, FieldInfo[]> = {
              Classification_Default__c: [
                idField,
                text('Name'),
                lookup('Classification__c', 'ProductClassification', true),
                lookup('Default_Product__c', 'Product2'),
              ],
            };
            const query = orgs.orgDeps.queryRecords;
            orgs.orgDeps.queryRecords = async (org, soql, onTruncated) =>
              /\bFROM Classification_Default__c\b/.test(soql)
                ? selectRows(tables, soql)
                : query(org, soql, onTruncated);
            const describe = orgs.orgDeps.describeFields;
            orgs.orgDeps.describeFields = async (org, object) =>
              fields[object] ?? describe(org, object);
            return orgs;
          }

          /** The asset's graph, with the defaults read under their classification. */
          function defaultsGraph(): ForgeGraph {
            const graph = assetGraph();
            graph.nodes.push(makeNode('Classification_Default__c'));
            graph.edges.push(
              { ...edge('ProductClassification', 'Classification_Default__c'), required: true },
              edge('Product2', 'Classification_Default__c'),
            );
            return graph;
          }

          it('reads the catalog again for the product only that record names, and writes both', async () => {
            const { orgDeps, inserted } = defaultsOrgs([
              {
                Id: HARDWARE_DEFAULT,
                Name: 'Hardware default',
                Classification__c: HARDWARE,
                Default_Product__c: product(5),
              },
              {
                Id: 'a0C000000000002AAA',
                Name: 'Services default',
                Classification__c: '11B000000000003AAA',
                Default_Product__c: product(4),
              },
            ]);
            const read = recordReads(orgDeps);

            const summary = await new ForgeExecutor(orgDeps).execute(
              defaultsGraph(),
              'src',
              'tgt',
              onProgress,
              { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
            );

            // Read by its id, the product brings nothing under it: no price.
            expect(read['Product2']).toEqual(new Set([product(1), product(6), product(5)]));
            expect(read['PricebookEntry']).toEqual(
              new Set([price('custom', 1), price('standard', 1), OLD_PRICE, price('standard', 6)]),
            );
            expect(inserted['Product2']).toEqual([
              { Name: 'Widget 1', BasedOnId: 'ProductClassification:Hardware' },
              { Name: 'Widget 6', BasedOnId: 'ProductClassification:Legacy' },
              { Name: 'Widget 5', BasedOnId: 'ProductClassification:Hardware' },
            ]);
            expect(inserted['Classification_Default__c']).toEqual([
              {
                Name: 'Hardware default',
                Classification__c: 'ProductClassification:Hardware',
                Default_Product__c: 'Product2:Widget 5',
              },
            ]);
            expect(
              Object.fromEntries(summary.readByObject.map((r) => [r.objectApiName, r.read])),
            ).toMatchObject({ Product2: 3, Classification_Default__c: 1 });
            expect(summary.errors).toEqual([]);
          });

          it('brings with a price only that record names its product, its book and its standard price', async () => {
            const PROMO_BOOK = '01s000000000005AAA';
            const PROMO_PRICE = '01u000000000055AAA';
            const orgs = defaultsOrgs([
              {
                Id: HARDWARE_DEFAULT,
                Name: 'Hardware default',
                Classification__c: HARDWARE,
                Default_Price__c: PROMO_PRICE,
              },
            ]);
            const query = orgs.orgDeps.queryRecords;
            const promo: Record<string, FakeRow[]> = {
              Pricebook2: [{ Id: PROMO_BOOK, Name: 'Promo', IsStandard: false }],
              PricebookEntry: [
                {
                  Id: PROMO_PRICE,
                  Name: 'Widget 5 promo',
                  Pricebook2Id: PROMO_BOOK,
                  Product2Id: product(5),
                  UnitPrice: '7',
                },
              ],
            };
            orgs.orgDeps.queryRecords = async (org, soql, onTruncated) => {
              const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
              const rows = await query(org, soql, onTruncated);
              return promo[object] && /\bWHERE Id IN\b/.test(soql)
                ? [...rows, ...selectRows(promo, soql)]
                : rows;
            };
            const describe = orgs.orgDeps.describeFields;
            orgs.orgDeps.describeFields = async (org, object) =>
              object === 'Classification_Default__c'
                ? [
                    idField,
                    text('Name'),
                    lookup('Classification__c', 'ProductClassification', true),
                    lookup('Default_Price__c', 'PricebookEntry'),
                  ]
                : describe(org, object);
            const { orgDeps, inserted } = orgs;
            const graph = defaultsGraph();
            graph.edges.push(edge('PricebookEntry', 'Classification_Default__c'));

            const summary = await new ForgeExecutor(orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
            );

            expect(inserted['Pricebook2'].map((r) => r['Name'])).toEqual([
              'Custom',
              'Quotes',
              'Promo',
            ]);
            expect(inserted['Product2'].map((r) => r['Name'])).toEqual([
              'Widget 1',
              'Widget 6',
              'Widget 5',
            ]);
            // The standard price first, as the platform takes a custom one only after it.
            expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
              'Widget 1 standard',
              'Widget 6 standard',
              'Widget 5 standard',
              'Widget 1 custom',
              'Widget 6 quotes',
              'Widget 5 promo',
            ]);
            expect(inserted['PricebookEntry'].at(-1)).toMatchObject({
              Product2Id: 'Product2:Widget 5',
              Pricebook2Id: 'Pricebook2:Promo',
            });
            expect(inserted['Classification_Default__c']).toEqual([
              {
                Name: 'Hardware default',
                Classification__c: 'ProductClassification:Hardware',
                Default_Price__c: 'PricebookEntry:Widget 5 promo',
              },
            ]);
            expect(summary.errors).toEqual([]);
          });

          it('says in a dry run the rows the second read would add', async () => {
            const { orgDeps } = defaultsOrgs([
              {
                Id: HARDWARE_DEFAULT,
                Name: 'Hardware default',
                Classification__c: HARDWARE,
                Default_Product__c: product(5),
              },
            ]);

            const summary = await new ForgeExecutor(orgDeps).execute(
              defaultsGraph(),
              'src',
              'tgt',
              onProgress,
              { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity', dryRun: true },
            );

            const said = progressEvents.map((e) => e.message);
            expect(said).toContain('[dry-run] Product2: 2 record(s) would be inserted');
            expect(said).toContain(
              '[dry-run] Product2: 1 more record(s) would be inserted, named by records read after the catalog',
            );
            expect(summary.readByObject.find((r) => r.objectApiName === 'Product2')?.read).toBe(3);
          });

          describe('a product the second read brings, based on a classification no read took', () => {
            const SERVICES = '11B000000000003AAA';

            /** The defaults' org, the fifth widget based on the services classification. */
            function servicesOrgs() {
              const orgs = defaultsOrgs([
                {
                  Id: HARDWARE_DEFAULT,
                  Name: 'Hardware default',
                  Classification__c: HARDWARE,
                  Default_Product__c: product(5),
                },
                {
                  Id: 'a0C000000000002AAA',
                  Name: 'Services default',
                  Classification__c: SERVICES,
                  Default_Product__c: product(4),
                },
              ]);
              const query = orgs.orgDeps.queryRecords;
              orgs.orgDeps.queryRecords = async (org, soql, onTruncated) => {
                const rows = await query(org, soql, onTruncated);
                return /\bFROM Product2\b/.test(soql)
                  ? rows.map((row) =>
                      row['Id'] === product(5) ? { ...row, BasedOnId: SERVICES } : row,
                    )
                  : rows;
              };
              return orgs;
            }

            it('reads that classification and what is under it, and nothing past them', async () => {
              // Read again for the hardware default's product, the catalog
              // brought the fifth widget: its classification was one no read
              // took, and the widget went to the target without it.
              const { orgDeps, inserted } = servicesOrgs();
              const read = recordReads(orgDeps);

              const summary = await new ForgeExecutor(orgDeps).execute(
                defaultsGraph(),
                'src',
                'tgt',
                onProgress,
                { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
              );

              expect(read['ProductClassification']).toEqual(new Set([HARDWARE, LEGACY, SERVICES]));
              expect(inserted['Product2']).toContainEqual({
                Name: 'Widget 5',
                BasedOnId: 'ProductClassification:Services',
              });
              // Under that classification, its default: the product it names
              // is not read by the catalog a third time, and the lookup is said.
              expect(inserted['Classification_Default__c']).toContainEqual({
                Name: 'Services default',
                Classification__c: 'ProductClassification:Services',
              });
              expect(read['Product2']).toEqual(new Set([product(1), product(6), product(5)]));
              expect(summary.errors).toContainEqual(
                leftEmptyOutsideTheClone(
                  'Classification_Default__c',
                  'Default_Product__c',
                  'Product2',
                  1,
                ),
              );
              expect(summary.errors.some((e) => e.objectApiName === '__pass2__')).toBe(false);
            });

            it('says in a dry run the rows it would add for it', async () => {
              const { orgDeps } = servicesOrgs();

              const summary = await new ForgeExecutor(orgDeps).execute(
                defaultsGraph(),
                'src',
                'tgt',
                onProgress,
                { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity', dryRun: true },
              );

              const said = progressEvents.map((e) => e.message);
              expect(said).toContain(
                '[dry-run] ProductClassification: 1 more record(s) would be inserted, for what the catalog read again brought',
              );
              expect(said).toContain(
                '[dry-run] Classification_Default__c: 1 more record(s) would be inserted, for what the catalog read again brought',
              );
              expect(
                summary.readByObject.find((r) => r.objectApiName === 'ProductClassification')?.read,
              ).toBe(3);
            });
          });

          it('counts in a dry run a price the second read finds against those the first read took', async () => {
            // A book prices a product once — per selling model and currency —
            // and the source held a second price of the first widget in the
            // book its line uses: a real run writes one of the two, and a dry
            // run counted the second as one more.
            const DUPLICATE_PRICE = '01u000000000099AAA';
            const orgs = defaultsOrgs([
              {
                Id: HARDWARE_DEFAULT,
                Name: 'Hardware default',
                Classification__c: HARDWARE,
                Default_Price__c: DUPLICATE_PRICE,
              },
            ]);
            const query = orgs.orgDeps.queryRecords;
            orgs.orgDeps.queryRecords = async (org, soql, onTruncated) => {
              const rows = await query(org, soql, onTruncated);
              return /\bFROM PricebookEntry WHERE Id IN\b/.test(soql) &&
                soql.includes(DUPLICATE_PRICE)
                ? [
                    ...rows,
                    {
                      Id: DUPLICATE_PRICE,
                      Name: 'Widget 1 custom again',
                      Pricebook2Id: CUSTOM_BOOK,
                      Product2Id: product(1),
                      UnitPrice: '9',
                    },
                  ]
                : rows;
            };
            const describe = orgs.orgDeps.describeFields;
            orgs.orgDeps.describeFields = async (org, object) =>
              object === 'Classification_Default__c'
                ? [
                    idField,
                    text('Name'),
                    lookup('Classification__c', 'ProductClassification', true),
                    lookup('Default_Price__c', 'PricebookEntry'),
                  ]
                : describe(org, object);
            const graph = defaultsGraph();
            graph.edges.push(edge('PricebookEntry', 'Classification_Default__c'));
            const options = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

            const real = await new ForgeExecutor(orgs.orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              options,
            );
            const dry = await new ForgeExecutor(orgs.orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              { ...options, dryRun: true },
            );

            const written = orgs.inserted['PricebookEntry'].map((r) => r['Name']);
            expect(written.filter((name) => String(name).startsWith('Widget 1 custom'))).toEqual([
              'Widget 1 custom',
            ]);
            const pricesRead = (summary: typeof real): number | undefined =>
              summary.readByObject.find((r) => r.objectApiName === 'PricebookEntry')?.read;
            expect(pricesRead(dry)).toBe(written.length);
            expect(pricesRead(dry)).toBe(pricesRead(real));
            expect(dry.wouldInsertCount).toBe(real.successCount);
          });

          it('reads no more of an object than the cap on each object, its first read counted', async () => {
            const { orgDeps } = defaultsOrgs([
              {
                Id: HARDWARE_DEFAULT,
                Name: 'Hardware default',
                Classification__c: HARDWARE,
                Default_Product__c: product(5),
              },
            ]);
            const read = recordReads(orgDeps);

            const summary = await new ForgeExecutor(orgDeps).execute(
              defaultsGraph(),
              'src',
              'tgt',
              onProgress,
              {
                rootRecordId: OPPORTUNITY,
                rootObjectApiName: 'Opportunity',
                maxRecordsPerObject: 2,
              },
            );

            expect(read['Product2']).toEqual(new Set([product(1), product(6)]));
            expect(summary.readByObject.find((r) => r.objectApiName === 'Product2')?.read).toBe(2);
          });

          it('reads the catalog once when the records under a classification name what it read', async () => {
            const { orgDeps } = defaultsOrgs([
              {
                Id: HARDWARE_DEFAULT,
                Name: 'Hardware default',
                Classification__c: HARDWARE,
                Default_Product__c: product(1),
              },
            ]);
            const sent: string[] = [];
            const query = orgDeps.queryRecords;
            orgDeps.queryRecords = async (org, soql, onTruncated) => {
              if (org === 'src') sent.push(soql);
              return query(org, soql, onTruncated);
            };

            const summary = await new ForgeExecutor(orgDeps).execute(
              defaultsGraph(),
              'src',
              'tgt',
              onProgress,
              { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
            );

            expect(sent.filter((soql) => /\bFROM Product2\b/.test(soql))).toHaveLength(1);
            expect(summary.errors).toEqual([]);
          });
        });

        it('reads the definition an attribute of that classification names, after it, and writes it first', async () => {
          // Read before the catalog, the definition nothing had named yet was
          // left out: the attribute went to the target without it, and was
          // refused, REQUIRED_FIELD_MISSING: AttributeDefinitionId.
          const COLOUR = '0tj000000000001AAA';
          const extraTables: Record<string, FakeRow[]> = {
            ProductClassificationAttr: [
              {
                Id: '11C000000000001AAA',
                Name: 'Colour',
                ProductClassificationId: HARDWARE,
                AttributeDefinitionId: COLOUR,
              },
            ],
            AttributeDefinition: [
              { Id: COLOUR, Name: 'Colour' },
              { Id: '0tj000000000002AAA', Name: 'Size' },
            ],
          };
          const extraFields: Record<string, FieldInfo[]> = {
            ProductClassificationAttr: [
              idField,
              text('Name'),
              lookup('ProductClassificationId', 'ProductClassification', true),
              lookup('AttributeDefinitionId', 'AttributeDefinition', true),
            ],
            AttributeDefinition: [idField, text('Name')],
          };
          const { orgDeps, inserted } = assetOrgs();
          const describe = orgDeps.describeFields;
          orgDeps.describeFields = async (org, object) =>
            extraFields[object] ?? describe(org, object);
          const query = orgDeps.queryRecords;
          orgDeps.queryRecords = async (org, soql, onTruncated) => {
            const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
            return object in extraTables
              ? selectRows(extraTables, soql)
              : query(org, soql, onTruncated);
          };
          const read = recordReads(orgDeps);
          const graph = assetGraph();
          graph.nodes.push(makeNode('AttributeDefinition'), makeNode('ProductClassificationAttr'));
          graph.edges.push(
            { ...edge('ProductClassification', 'ProductClassificationAttr'), required: true },
            { ...edge('AttributeDefinition', 'ProductClassificationAttr'), required: true },
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' },
          );

          expect(read['AttributeDefinition']).toEqual(new Set([COLOUR]));
          expect(inserted['AttributeDefinition']).toEqual([{ Name: 'Colour' }]);
          expect(inserted['ProductClassificationAttr']).toEqual([
            {
              Name: 'Colour',
              ProductClassificationId: 'ProductClassification:Hardware',
              AttributeDefinitionId: 'AttributeDefinition:Colour',
            },
          ]);
          expect(summary.errors).toEqual([]);
        });
      });

      it('still brings every price of a price book it is rooted at, with only their standard prices', async () => {
        // Rooted at the catalog, the book is what is cloned. The standard
        // book matched beside it used to count as a book in scope as well,
        // and brought its every price — widgets 5 and 6 included, which the
        // cloned book does not sell.
        const tables = catalogTables();
        tables['PricebookEntry'] = tables['PricebookEntry'].filter(
          (row) => row['Id'] !== price('custom', 5) && row['Id'] !== price('custom', 6),
        );
        const { orgDeps, inserted } = fakeOrgs(tables, catalogFields);
        const read = recordReads(orgDeps);
        // Two levels around a price book: its prices are walked, and their
        // lookups with them.
        const graph = makeGraph(
          [makeNode('Pricebook2'), makeNode('PricebookEntry'), makeNode('Product2')],
          [
            { ...edge('Pricebook2', 'PricebookEntry'), required: true },
            { ...edge('Product2', 'PricebookEntry'), required: true },
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: CUSTOM_BOOK,
          rootObjectApiName: 'Pricebook2',
        });

        expect(read['PricebookEntry']).toEqual(
          new Set([1, 2, 3, 4].flatMap((n) => [price('custom', n), price('standard', n)])),
        );
        expect(inserted['Pricebook2'].map((r) => r['Name'])).toEqual(['Custom']);
        expect(inserted['Product2'].map((r) => r['Name'])).toEqual([
          'Widget 1',
          'Widget 2',
          'Widget 3',
          'Widget 4',
        ]);
        expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
          'Widget 1 standard',
          'Widget 2 standard',
          'Widget 3 standard',
          'Widget 4 standard',
          'Widget 1 custom',
          'Widget 2 custom',
          'Widget 3 custom',
          'Widget 4 custom',
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('clones the other books the records of a price book it is rooted at name', async () => {
        // An opportunity priced from the book has a quote priced from another
        // one. The book the clone is rooted at was read by its id alone, once,
        // before anything named another: the quote went to the target without
        // its book, and its line's price with no book at all.
        const QUOTE = '0Q0000000000001AAA';
        const QUOTE_PRICE = '01u000000000035AAA';
        const UNSOLD_QUOTE_PRICE = '01u000000000036AAA';
        const tables = catalogTables();
        tables['PricebookEntry'].push(
          {
            Id: QUOTE_PRICE,
            Name: 'Widget 5 quotes',
            Pricebook2Id: QUOTE_BOOK,
            Product2Id: product(5),
            UnitPrice: '9',
          },
          {
            Id: UNSOLD_QUOTE_PRICE,
            Name: 'Widget 6 quotes',
            Pricebook2Id: QUOTE_BOOK,
            Product2Id: product(6),
            UnitPrice: '9',
          },
        );
        const { orgDeps, inserted } = fakeOrgs(
          {
            ...tables,
            Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Pricebook2Id: CUSTOM_BOOK }],
            Quote: [
              { Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY, Pricebook2Id: QUOTE_BOOK },
            ],
            QuoteLineItem: [
              {
                Id: '0QL000000000001AAA',
                QuoteId: QUOTE,
                PricebookEntryId: QUOTE_PRICE,
                Product2Id: product(5),
                Quantity: '1',
              },
            ],
          },
          {
            ...catalogFields,
            Opportunity: [idField, text('Name'), lookup('Pricebook2Id', 'Pricebook2')],
            Quote: [
              idField,
              text('Name'),
              lookup('OpportunityId', 'Opportunity'),
              lookup('Pricebook2Id', 'Pricebook2'),
            ],
            QuoteLineItem: [
              idField,
              lookup('QuoteId', 'Quote', true),
              lookup('PricebookEntryId', 'PricebookEntry', true),
              lookup('Product2Id', 'Product2', true),
              text('Quantity'),
            ],
          },
        );
        const read = recordReads(orgDeps);
        const graph = makeGraph(
          [
            makeNode('Pricebook2'),
            makeNode('PricebookEntry'),
            makeNode('Opportunity'),
            makeNode('Quote'),
            makeNode('Product2'),
            makeNode('QuoteLineItem'),
          ],
          [
            { ...edge('Pricebook2', 'PricebookEntry'), required: true },
            { ...edge('Product2', 'PricebookEntry'), required: true },
            edge('Pricebook2', 'Opportunity'),
            edge('Pricebook2', 'Quote'),
            edge('Opportunity', 'Quote'),
            { ...edge('Quote', 'QuoteLineItem'), required: true },
            { ...edge('PricebookEntry', 'QuoteLineItem'), required: true },
            { ...edge('Product2', 'QuoteLineItem'), required: true },
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: CUSTOM_BOOK,
          rootObjectApiName: 'Pricebook2',
        });

        // Named, the other book is read by its id, and brings none of its prices.
        expect(read['PricebookEntry'].has(QUOTE_PRICE)).toBe(true);
        expect(read['PricebookEntry'].has(UNSOLD_QUOTE_PRICE)).toBe(false);
        expect(inserted['Pricebook2'].map((r) => r['Name'])).toEqual(['Custom', 'Quotes']);
        expect(inserted['Quote']).toEqual([
          { Name: 'Offer', OpportunityId: 'Opportunity:Deal', Pricebook2Id: 'Pricebook2:Quotes' },
        ]);
        expect(
          inserted['PricebookEntry'].find((r) => r['Name'] === 'Widget 5 quotes'),
        ).toMatchObject({ Product2Id: 'Product2:Widget 5', Pricebook2Id: 'Pricebook2:Quotes' });
        expect(inserted['QuoteLineItem']).toEqual([
          {
            QuoteId: 'Quote:Offer',
            PricebookEntryId: 'PricebookEntry:Widget 5 quotes',
            Product2Id: 'Product2:Widget 5',
            Quantity: '1',
          },
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('reads the standard prices of 700 products in statements a request URI holds', async () => {
        // The standard prices were asked for in one statement naming every
        // product the custom prices use. Past some six hundred products it no
        // longer fit the request URI a query travels in, which the org
        // refuses: the run went on without a single standard price, and the
        // platform refuses a custom price that has none.
        const widgets = Array.from({ length: 700 }, (_, i) => i + 1);
        const widget = (n: number): string => `01t${String(n).padStart(15, '0')}`;
        const priceOf = (book: 1 | 2, n: number): string =>
          `01u${book}${String(n).padStart(14, '0')}`;
        const { orgDeps, inserted } = fakeOrgs(
          {
            Pricebook2: [
              { Id: STANDARD_BOOK, Name: 'Standard', IsStandard: true },
              { Id: CUSTOM_BOOK, Name: 'Custom', IsStandard: false },
            ],
            Product2: widgets.map((n) => ({ Id: widget(n), Name: `Widget ${n}` })),
            PricebookEntry: widgets.flatMap((n) => [
              {
                Id: priceOf(1, n),
                Name: `Widget ${n} standard`,
                Pricebook2Id: STANDARD_BOOK,
                Product2Id: widget(n),
                UnitPrice: '10',
              },
              {
                Id: priceOf(2, n),
                Name: `Widget ${n} custom`,
                Pricebook2Id: CUSTOM_BOOK,
                Product2Id: widget(n),
                UnitPrice: '8',
              },
            ]),
            Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Pricebook2Id: CUSTOM_BOOK }],
            OpportunityLineItem: widgets.map((n) => ({
              Id: `00k${String(n).padStart(15, '0')}`,
              OpportunityId: OPPORTUNITY,
              PricebookEntryId: priceOf(2, n),
              Product2Id: widget(n),
              Quantity: '1',
            })),
          },
          {
            ...catalogFields,
            Opportunity: [idField, text('Name'), lookup('Pricebook2Id', 'Pricebook2')],
            OpportunityLineItem: [
              idField,
              lookup('OpportunityId', 'Opportunity', true),
              lookup('PricebookEntryId', 'PricebookEntry'),
              lookup('Product2Id', 'Product2'),
              text('Quantity'),
            ],
          },
        );
        // Salesforce refuses a request URI much past 16 000 characters.
        const sent: string[] = [];
        const query = orgDeps.queryRecords;
        orgDeps.queryRecords = async (org, soql, onTruncated) => {
          sent.push(soql);
          if (encodeURIComponent(soql).length > 16_000) throw new Error('414 URI Too Long');
          return query(org, soql, onTruncated);
        };
        const graph = makeGraph(
          [
            makeNode('Opportunity'),
            makeNode('Pricebook2'),
            makeNode('Product2'),
            makeNode('OpportunityLineItem'),
            makeNode('PricebookEntry'),
          ],
          [
            edge('Pricebook2', 'Opportunity'),
            edge('Opportunity', 'OpportunityLineItem'),
            { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
            edge('Product2', 'OpportunityLineItem'),
            edge('Pricebook2', 'PricebookEntry'),
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        expect(summary.errors).toEqual([]);
        expect(
          inserted['PricebookEntry'].filter((row) => row['Pricebook2Id'] === STANDARD_BOOK),
        ).toHaveLength(widgets.length);
        expect(sent.filter((soql) => encodeURIComponent(soql).length > 16_000)).toEqual([]);
      });

      it('writes the standard price of the currency its custom price is in', async () => {
        // An org with several currencies prices a product once per currency
        // in each book, and a custom price needs the standard price of its own
        // currency. One standard price was kept per product, the first read,
        // in dollars, and the custom price in euros the line uses had none.
        // The one in dollars, which no price of the clone is in, stays behind.
        const tables = catalogTables();
        tables['PricebookEntry'] = [
          {
            ...priceRow('standard', 1, '10'),
            Name: 'Widget 1 standard USD',
            CurrencyIsoCode: 'USD',
          },
          {
            ...priceRow('standard', 1, '9'),
            Id: `${price('standard', 1).slice(0, 15)}EUR`,
            Name: 'Widget 1 standard EUR',
            CurrencyIsoCode: 'EUR',
          },
          { ...priceRow('custom', 1, '8'), Name: 'Widget 1 custom EUR', CurrencyIsoCode: 'EUR' },
        ];
        const { orgDeps, inserted } = fakeOrgs(
          {
            ...tables,
            Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal', Pricebook2Id: CUSTOM_BOOK }],
            OpportunityLineItem: [
              {
                Id: '00k000000000001AAA',
                OpportunityId: OPPORTUNITY,
                PricebookEntryId: price('custom', 1),
                Product2Id: product(1),
                Quantity: '1',
              },
            ],
          },
          {
            ...catalogFields,
            PricebookEntry: [...catalogFields['PricebookEntry'], text('CurrencyIsoCode')],
            Opportunity: [idField, text('Name'), lookup('Pricebook2Id', 'Pricebook2')],
            OpportunityLineItem: [
              idField,
              lookup('OpportunityId', 'Opportunity', true),
              lookup('PricebookEntryId', 'PricebookEntry'),
              lookup('Product2Id', 'Product2'),
              text('Quantity'),
            ],
          },
        );
        const graph = makeGraph(
          [
            makeNode('Opportunity'),
            makeNode('Pricebook2'),
            makeNode('Product2'),
            makeNode('OpportunityLineItem'),
            makeNode('PricebookEntry'),
          ],
          [
            edge('Pricebook2', 'Opportunity'),
            edge('Opportunity', 'OpportunityLineItem'),
            { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
            edge('Product2', 'OpportunityLineItem'),
            edge('Pricebook2', 'PricebookEntry'),
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
          'Widget 1 standard EUR',
          'Widget 1 custom EUR',
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('takes the standard price of each currency its lines use, and of no other', async () => {
        // The books price every widget once per currency the org holds. A deal
        // in euros and one in dollars each use one custom price, and the
        // standard prices were taken by product: all three currencies of both
        // widgets, four of them standard prices no price the clone writes needs.
        const priceIn = (book: 'standard' | 'custom', n: number, currency: string): FakeRow => ({
          ...priceRow(book, n, book === 'standard' ? '10' : '8'),
          Id: `${price(book, n).slice(0, 15)}${currency}`,
          Name: `Widget ${n} ${book} ${currency}`,
          CurrencyIsoCode: currency,
        });
        const tables = catalogTables();
        tables['PricebookEntry'] = [1, 2].flatMap((n) =>
          (['standard', 'custom'] as const).flatMap((book) =>
            ['USD', 'EUR', 'GBP'].map((currency) => priceIn(book, n, currency)),
          ),
        );
        const { orgDeps, inserted } = fakeOrgs(
          {
            ...tables,
            Account: [{ Id: ACCOUNT, Name: 'Acme' }],
            Opportunity: [
              {
                Id: OPPORTUNITY,
                Name: 'Euro deal',
                AccountId: ACCOUNT,
                Pricebook2Id: CUSTOM_BOOK,
                CurrencyIsoCode: 'EUR',
              },
              {
                Id: OTHER_OPPORTUNITY,
                Name: 'Dollar deal',
                AccountId: ACCOUNT,
                Pricebook2Id: CUSTOM_BOOK,
                CurrencyIsoCode: 'USD',
              },
            ],
            OpportunityLineItem: [
              {
                Id: '00k000000000001AAA',
                OpportunityId: OPPORTUNITY,
                PricebookEntryId: priceIn('custom', 1, 'EUR')['Id'],
                Product2Id: product(1),
                Quantity: '1',
              },
              {
                Id: '00k000000000002AAA',
                OpportunityId: OTHER_OPPORTUNITY,
                PricebookEntryId: priceIn('custom', 2, 'USD')['Id'],
                Product2Id: product(2),
                Quantity: '1',
              },
            ],
          },
          {
            ...catalogFields,
            PricebookEntry: [...catalogFields['PricebookEntry'], text('CurrencyIsoCode')],
            Account: [idField, text('Name')],
            Opportunity: [
              idField,
              text('Name'),
              lookup('AccountId', 'Account'),
              lookup('Pricebook2Id', 'Pricebook2'),
              text('CurrencyIsoCode'),
            ],
            OpportunityLineItem: [
              idField,
              lookup('OpportunityId', 'Opportunity', true),
              lookup('PricebookEntryId', 'PricebookEntry'),
              lookup('Product2Id', 'Product2'),
              text('Quantity'),
            ],
          },
        );
        const graph = makeGraph(
          [
            makeNode('Account'),
            makeNode('Opportunity'),
            makeNode('Pricebook2'),
            makeNode('Product2'),
            makeNode('OpportunityLineItem'),
            makeNode('PricebookEntry'),
          ],
          [
            edge('Account', 'Opportunity'),
            edge('Pricebook2', 'Opportunity'),
            edge('Opportunity', 'OpportunityLineItem'),
            { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
            edge('Product2', 'OpportunityLineItem'),
            edge('Pricebook2', 'PricebookEntry'),
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
        });

        expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
          'Widget 1 standard EUR',
          'Widget 2 standard USD',
          'Widget 1 custom EUR',
          'Widget 2 custom USD',
        ]);
        expect(inserted['OpportunityLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
          'PricebookEntry:Widget 1 custom EUR',
          'PricebookEntry:Widget 2 custom USD',
        ]);
        expect(progressEvents.map((e) => e.message)).toContain(
          'Added 2 standard price book entries the custom prices depend on',
        );
        expect(summary.errors).toEqual([]);
      });

      describe('a catalog the account in scope points at as well', () => {
        // Two levels around an opportunity take in its account and the
        // account's children: a product naming the account as its supplier, a
        // price book made for it. Each such lookup is a read under the account,
        // so the catalog counted as reached from above and was read at its turn
        // in parents-first order, before the lines had named any of it — and
        // never again. The products and books the lines named were left out,
        // and every price went to the target without them.
        const QUOTE = '0Q0000000000001AAA';
        const QUOTE_PRICE = '01u000000000035AAA';
        const ACCOUNT_BOOK = '01s000000000004AAA';
        const ACCOUNT_PRICE = '01u000000000044AAA';
        const rooted = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

        /**
         * The opportunity's lines price widgets 1 to 3 from its book, and its
         * quote prices widget 5 from a book of its own. With `own`, the
         * account also supplies widget 6 and has a book pricing widget 4.
         */
        function accountCatalog(own: boolean) {
          const tables = catalogTables();
          tables['Product2'] = tables['Product2'].map((row) => ({
            ...row,
            Supplier__c: own && row['Id'] === product(6) ? ACCOUNT : null,
          }));
          tables['Pricebook2'] = tables['Pricebook2'].map((row) => ({ ...row, Account__c: null }));
          tables['PricebookEntry'].push({
            Id: QUOTE_PRICE,
            Name: 'Widget 5 quotes',
            Pricebook2Id: QUOTE_BOOK,
            Product2Id: product(5),
            UnitPrice: '9',
          });
          if (own) {
            tables['Pricebook2'].push({
              Id: ACCOUNT_BOOK,
              Name: 'Acme',
              IsStandard: false,
              Account__c: ACCOUNT,
            });
            tables['PricebookEntry'].push({
              Id: ACCOUNT_PRICE,
              Name: 'Widget 4 acme',
              Pricebook2Id: ACCOUNT_BOOK,
              Product2Id: product(4),
              UnitPrice: '7',
            });
          }
          return fakeOrgs(
            {
              ...tables,
              Account: [{ Id: ACCOUNT, Name: 'Acme' }],
              Opportunity: [
                { Id: OPPORTUNITY, Name: 'Deal', AccountId: ACCOUNT, Pricebook2Id: CUSTOM_BOOK },
              ],
              OpportunityLineItem: [1, 2, 3].map((n) => ({
                Id: `00k00000000000${n}AAA`,
                OpportunityId: OPPORTUNITY,
                PricebookEntryId: price('custom', n),
                Product2Id: product(n),
                Quantity: String(n),
              })),
              Quote: [
                { Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY, Pricebook2Id: QUOTE_BOOK },
              ],
              QuoteLineItem: [
                {
                  Id: '0QL000000000001AAA',
                  QuoteId: QUOTE,
                  PricebookEntryId: QUOTE_PRICE,
                  Product2Id: product(5),
                  Quantity: '1',
                },
              ],
            },
            {
              ...catalogFields,
              Account: [idField, text('Name')],
              Pricebook2: [...catalogFields['Pricebook2'], lookup('Account__c', 'Account')],
              Product2: [...catalogFields['Product2'], lookup('Supplier__c', 'Account')],
              Opportunity: [
                idField,
                text('Name'),
                lookup('AccountId', 'Account'),
                lookup('Pricebook2Id', 'Pricebook2'),
              ],
              OpportunityLineItem: [
                idField,
                lookup('OpportunityId', 'Opportunity', true),
                lookup('PricebookEntryId', 'PricebookEntry'),
                lookup('Product2Id', 'Product2'),
                text('Quantity'),
              ],
              Quote: [
                idField,
                text('Name'),
                lookup('OpportunityId', 'Opportunity'),
                lookup('Pricebook2Id', 'Pricebook2'),
              ],
              QuoteLineItem: [
                idField,
                lookup('QuoteId', 'Quote', true),
                lookup('PricebookEntryId', 'PricebookEntry', true),
                lookup('Product2Id', 'Product2', true),
                text('Quantity'),
              ],
            },
          );
        }

        /** Two levels around the opportunity, the account's children included. */
        function accountGraph(): ForgeGraph {
          return makeGraph(
            [
              makeNode('Opportunity'),
              makeNode('Account'),
              makeNode('Pricebook2'),
              makeNode('Product2'),
              makeNode('Quote'),
              makeNode('OpportunityLineItem'),
              makeNode('QuoteLineItem'),
              makeNode('PricebookEntry'),
            ],
            [
              edge('Account', 'Opportunity'),
              edge('Pricebook2', 'Opportunity'),
              edge('Account', 'Product2'),
              edge('Account', 'Pricebook2'),
              edge('Opportunity', 'Quote'),
              edge('Pricebook2', 'Quote'),
              edge('Opportunity', 'OpportunityLineItem'),
              { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
              edge('Product2', 'OpportunityLineItem'),
              { ...edge('Quote', 'QuoteLineItem'), required: true },
              { ...edge('PricebookEntry', 'QuoteLineItem'), required: true },
              { ...edge('Product2', 'QuoteLineItem'), required: true },
              { ...edge('Pricebook2', 'PricebookEntry'), required: true },
              { ...edge('Product2', 'PricebookEntry'), required: true },
            ],
          );
        }

        /** Each price written, by name: the product and the book it was sent with. */
        const pricesSent = (rows: Array<Record<string, unknown>> = []) =>
          Object.fromEntries(
            rows.map((row) => [String(row['Name']), [row['Product2Id'], row['Pricebook2Id']]]),
          );
        const names = (rows: Array<Record<string, unknown>> = []): string[] =>
          rows.map((row) => String(row['Name'])).sort();

        it('clones the products, prices and books its lines name', async () => {
          const { orgDeps, inserted } = accountCatalog(false);
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            accountGraph(),
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(read['Product2']).toEqual(new Set([1, 2, 3, 5].map(product)));
          expect(names(inserted['Product2'])).toEqual([
            'Widget 1',
            'Widget 2',
            'Widget 3',
            'Widget 5',
          ]);
          expect(names(inserted['Pricebook2'])).toEqual(['Custom', 'Quotes']);
          expect(pricesSent(inserted['PricebookEntry'])).toEqual({
            'Widget 1 standard': ['Product2:Widget 1', STANDARD_BOOK],
            'Widget 2 standard': ['Product2:Widget 2', STANDARD_BOOK],
            'Widget 3 standard': ['Product2:Widget 3', STANDARD_BOOK],
            'Widget 5 standard': ['Product2:Widget 5', STANDARD_BOOK],
            'Widget 1 custom': ['Product2:Widget 1', 'Pricebook2:Custom'],
            'Widget 2 custom': ['Product2:Widget 2', 'Pricebook2:Custom'],
            'Widget 3 custom': ['Product2:Widget 3', 'Pricebook2:Custom'],
            'Widget 5 quotes': ['Product2:Widget 5', 'Pricebook2:Quotes'],
          });
          expect(inserted['OpportunityLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
            'PricebookEntry:Widget 1 custom',
            'PricebookEntry:Widget 2 custom',
            'PricebookEntry:Widget 3 custom',
          ]);
          expect(inserted['QuoteLineItem']).toEqual([
            {
              QuoteId: 'Quote:Offer',
              PricebookEntryId: 'PricebookEntry:Widget 5 quotes',
              Product2Id: 'Product2:Widget 5',
              Quantity: '1',
            },
          ]);
          expect(summary.errors).toEqual([]);
        });

        it('still clones what the account reaches of the catalog, with the prices under it', async () => {
          // The widget the account supplies and the book made for it are
          // reached from above, and come with their prices as a book a clone
          // is rooted at does. Read at their turn, they also held every read
          // after them to what had been named so far: the quote line and the
          // account's price of a widget no line had named were left out.
          const { orgDeps, inserted } = accountCatalog(true);

          const summary = await new ForgeExecutor(orgDeps).execute(
            accountGraph(),
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(names(inserted['Product2'])).toEqual([1, 2, 3, 4, 5, 6].map((n) => `Widget ${n}`));
          expect(names(inserted['Pricebook2'])).toEqual(['Acme', 'Custom', 'Quotes']);
          expect(pricesSent(inserted['PricebookEntry'])).toEqual({
            ...Object.fromEntries(
              [1, 2, 3, 4, 5, 6].map((n) => [
                `Widget ${n} standard`,
                [`Product2:Widget ${n}`, STANDARD_BOOK],
              ]),
            ),
            ...Object.fromEntries(
              [1, 2, 3, 6].map((n) => [
                `Widget ${n} custom`,
                [`Product2:Widget ${n}`, 'Pricebook2:Custom'],
              ]),
            ),
            'Widget 4 acme': ['Product2:Widget 4', 'Pricebook2:Acme'],
            'Widget 5 quotes': ['Product2:Widget 5', 'Pricebook2:Quotes'],
          });
          expect(inserted['OpportunityLineItem']).toHaveLength(3);
          expect(inserted['QuoteLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
            'PricebookEntry:Widget 5 quotes',
          ]);
          expect(summary.errors).toEqual([]);
        });

        it('counts what it read of each object as what it wrote of it, the catalog read twice included', async () => {
          // The widget the account supplies and its book are read at their
          // turn, and read again once the lines have named what they price:
          // the second read is what the run clones.
          const { orgDeps, inserted } = accountCatalog(true);

          const summary = await new ForgeExecutor(orgDeps).execute(
            accountGraph(),
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(
            Object.fromEntries(summary.readByObject.map((r) => [r.objectApiName, r.read])),
          ).toEqual(
            Object.fromEntries(
              Object.entries(inserted).map(([object, rows]) => [object, rows.length]),
            ),
          );
          expect(summary.readByObject.find((r) => r.objectApiName === 'Product2')?.read).toBe(6);
          expect(summary.errors).toEqual([]);
        });

        it('says in a dry run what a real run writes of the catalog, once per object', async () => {
          const real = accountCatalog(true);
          await new ForgeExecutor(real.orgDeps).execute(
            accountGraph(),
            'src',
            'tgt',
            () => undefined,
            rooted,
          );
          const { orgDeps, inserted } = accountCatalog(true);

          const summary = await new ForgeExecutor(orgDeps).execute(
            accountGraph(),
            'src',
            'tgt',
            onProgress,
            { ...rooted, dryRun: true },
          );

          expect(inserted).toEqual({});
          const said = progressEvents.map((e) => e.message);
          for (const object of ['Pricebook2', 'Product2', 'PricebookEntry']) {
            expect(said.filter((m) => m.startsWith(`[dry-run] ${object}:`))).toEqual([
              `[dry-run] ${object}: ${real.inserted[object].length} record(s) would be inserted`,
            ]);
          }
          expect(summary.wouldInsertCount).toBe(
            Object.values(real.inserted).reduce((sum, rows) => sum + rows.length, 0),
          );
        });
      });
    });

    describe('a catalog sold under selling models', () => {
      const OPPORTUNITY = '006000000000001AAA';
      const OTHER_OPPORTUNITY = '006000000000002AAA';
      const QUOTE = '0Q0000000000001AAA';
      const STANDARD = '01s000000000001AAA';
      const CUSTOM = '01s000000000002AAA';
      const ONE_TIME = '0jP000000000001AAA';
      const YEARLY = '0jP000000000002AAA';
      const product = (n: number): string => `01t00000000000${n}AAA`;
      /** Each model a number, each book a digit: a price's id says what it is. */
      const MODELS: Record<string, [string | null, number]> = {
        none: [null, 0],
        once: [ONE_TIME, 1],
        yearly: [YEARLY, 2],
      };
      const price = (book: 'standard' | 'custom', model: string, n: number): string =>
        `01u00000000${book === 'standard' ? 1 : 2}${MODELS[model][1]}${n}0AAA`;
      const priceRow = (
        book: 'standard' | 'custom',
        model: string,
        n: number,
        active = true,
      ): FakeRow => ({
        Id: price(book, model, n),
        Name: `Widget ${n} ${book} ${model}`,
        Pricebook2Id: book === 'standard' ? STANDARD : CUSTOM,
        Product2Id: product(n),
        ProductSellingModelId: MODELS[model][0],
        IsActive: active,
      });
      const line = (id: string, n: number, model: string): FakeRow => ({
        Id: id,
        OpportunityId: OPPORTUNITY,
        PricebookEntryId: price('custom', model, n),
        Product2Id: product(n),
      });

      /**
       * A source org sold as a real one was: every widget priced from before
       * selling models, deactivated, and again under the one-time model; the
       * first also sold yearly, and a fourth only on another opportunity.
       */
      function tables(): Record<string, FakeRow[]> {
        return {
          Pricebook2: [
            { Id: STANDARD, Name: 'Standard', IsStandard: true },
            { Id: CUSTOM, Name: 'Custom', IsStandard: false },
          ],
          Product2: [1, 2, 3, 4].map((n) => ({ Id: product(n), Name: `Widget ${n}` })),
          ProductSellingModel: [
            { Id: ONE_TIME, Name: 'One time', SellingModelType: 'OneTime' },
            { Id: YEARLY, Name: 'Yearly', SellingModelType: 'TermDefined' },
          ],
          ProductSellingModelOption: [
            ...[1, 2, 3, 4].map((n) => ({
              Id: `0iO00000000000${n}AAA`,
              Product2Id: product(n),
              ProductSellingModelId: ONE_TIME,
              IsDefault: true,
            })),
            {
              Id: '0iO000000000009AAA',
              Product2Id: product(1),
              ProductSellingModelId: YEARLY,
              IsDefault: false,
            },
          ],
          PricebookEntry: [
            ...[1, 2, 3, 4].flatMap((n) => [
              priceRow('standard', 'none', n, false),
              priceRow('standard', 'once', n),
              priceRow('custom', 'none', n, false),
              priceRow('custom', 'once', n),
            ]),
            priceRow('standard', 'yearly', 1),
            priceRow('custom', 'yearly', 1),
          ],
          Opportunity: [
            { Id: OPPORTUNITY, Name: 'Deal', Pricebook2Id: CUSTOM },
            { Id: OTHER_OPPORTUNITY, Name: 'Other deal', Pricebook2Id: CUSTOM },
          ],
          OpportunityLineItem: [
            line('00k000000000001AAA', 1, 'once'),
            line('00k000000000002AAA', 2, 'once'),
            // Lines from before selling models, on their old prices: one of a
            // widget another line buys under the one-time model.
            line('00k000000000003AAA', 3, 'none'),
            line('00k000000000005AAA', 1, 'none'),
            { ...line('00k000000000004AAA', 4, 'once'), OpportunityId: OTHER_OPPORTUNITY },
          ],
          Quote: [{ Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY }],
          QuoteLineItem: [
            {
              Id: '0QL000000000001AAA',
              QuoteId: QUOTE,
              PricebookEntryId: price('custom', 'once', 2),
              Product2Id: product(2),
            },
          ],
        };
      }
      const fields: Record<string, FieldInfo[]> = {
        Pricebook2: [idField, text('Name'), { ...text('IsStandard'), createable: false }],
        Product2: [idField, text('Name')],
        ProductSellingModel: [idField, text('Name'), text('SellingModelType')],
        ProductSellingModelOption: [
          idField,
          lookup('Product2Id', 'Product2', true),
          lookup('ProductSellingModelId', 'ProductSellingModel', true),
          text('IsDefault'),
        ],
        PricebookEntry: [
          idField,
          text('Name'),
          lookup('Pricebook2Id', 'Pricebook2', true),
          lookup('Product2Id', 'Product2', true),
          lookup('ProductSellingModelId', 'ProductSellingModel'),
          text('IsActive'),
        ],
        Opportunity: [idField, text('Name'), lookup('Pricebook2Id', 'Pricebook2')],
        OpportunityLineItem: [
          idField,
          lookup('OpportunityId', 'Opportunity', true),
          lookup('PricebookEntryId', 'PricebookEntry'),
          lookup('Product2Id', 'Product2'),
        ],
        Quote: [idField, text('Name'), lookup('OpportunityId', 'Opportunity')],
        QuoteLineItem: [
          idField,
          lookup('QuoteId', 'Quote', true),
          lookup('PricebookEntryId', 'PricebookEntry', true),
          lookup('Product2Id', 'Product2', true),
        ],
      };
      /**
       * The graph two levels around the opportunity, in the order discovery
       * met it: the prices before the products, the quote line before the
       * prices, and nothing walked at the edge — no option, no edge from a
       * price to the quote line or from a product to a price.
       */
      function graph(): ForgeGraph {
        return makeGraph(
          [
            makeNode('Opportunity'),
            makeNode('Pricebook2'),
            makeNode('Quote'),
            makeNode('ProductSellingModel'),
            makeNode('QuoteLineItem'),
            makeNode('PricebookEntry'),
            makeNode('OpportunityLineItem'),
            makeNode('Product2'),
          ],
          [
            edge('Pricebook2', 'Opportunity'),
            edge('Opportunity', 'Quote'),
            { ...edge('Quote', 'QuoteLineItem'), required: true },
            edge('Opportunity', 'OpportunityLineItem'),
            { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
            edge('Product2', 'OpportunityLineItem'),
            edge('Pricebook2', 'PricebookEntry'),
          ],
        );
      }

      /**
       * A target that refuses what the platform refuses: a price whose product
       * is not there, a price under a model its product has no option for, a
       * custom price with no standard price of the same product and model,
       * and a line whose price is not there.
       */
      function platform(
        orgDeps: ForgeExecutorDeps,
        inserted: Record<string, Array<Record<string, unknown>>>,
      ) {
        const insert = orgDeps.insertRecords;
        const refused: string[] = [];
        const has = (object: string, test: (row: Record<string, unknown>) => boolean): boolean =>
          (inserted[object] ?? []).some(test);
        orgDeps.insertRecords = async (org, object, rows) => {
          const why = rows.map((row): string | undefined => {
            if (object === 'PricebookEntry') {
              if (!String(row['Product2Id'] ?? '').startsWith('Product2:')) {
                return 'REQUIRED_FIELD_MISSING: Product2Id';
              }
              const model = row['ProductSellingModelId'] ?? null;
              if (
                model !== null &&
                !has(
                  'ProductSellingModelOption',
                  (o) =>
                    o['Product2Id'] === row['Product2Id'] && o['ProductSellingModelId'] === model,
                )
              ) {
                return 'FIELD_INTEGRITY_EXCEPTION: add a product selling model option to the product first';
              }
              if (
                row['Pricebook2Id'] !== STANDARD &&
                !has(
                  'PricebookEntry',
                  (p) =>
                    p['Pricebook2Id'] === STANDARD &&
                    p['Product2Id'] === row['Product2Id'] &&
                    (p['ProductSellingModelId'] ?? null) === model,
                )
              ) {
                return 'STANDARD_PRICE_NOT_DEFINED: no standard price for this product';
              }
            }
            if (
              (object === 'OpportunityLineItem' ||
                object === 'QuoteLineItem' ||
                object === 'OrderItem') &&
              !String(row['PricebookEntryId'] ?? '').startsWith('PricebookEntry:')
            ) {
              return 'FIELD_INTEGRITY_EXCEPTION: must specify pricebook entry id';
            }
            return undefined;
          });
          const accepted = rows.filter((_, i) => why[i] === undefined);
          const results = accepted.length > 0 ? await insert(org, object, accepted) : [];
          let next = 0;
          return rows.map((row, i) => {
            const reason = why[i];
            if (reason === undefined) return results[next++];
            refused.push(`${object} ${String(row['Name'] ?? row['Product2Id'])}: ${reason}`);
            return { id: '', success: false, errors: [reason] };
          });
        };
        return refused;
      }

      it('clones the options of the products it prices, and every price and line sold under them', async () => {
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);
        const refused = platform(orgDeps, inserted);
        const read = recordReads(orgDeps);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
          },
        );

        expect(refused).toEqual([]);
        // The options of the three products, under the one model the prices
        // name: not the yearly one, not the fourth product's.
        expect(inserted['ProductSellingModelOption']).toEqual(
          [1, 2, 3].map((n) => ({
            Product2Id: `Product2:Widget ${n}`,
            ProductSellingModelId: 'ProductSellingModel:One time',
            IsDefault: true,
          })),
        );
        expect(inserted['ProductSellingModel'].map((r) => r['Name'])).toEqual(['One time']);
        expect([...read['PricebookEntry']].filter((id) => id.endsWith('40AAA'))).toEqual([]);
        // Each custom price with the standard price of its own selling model:
        // the first widget keeps both of its prices, old and one-time.
        expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
          'Widget 1 standard none',
          'Widget 1 standard once',
          'Widget 2 standard once',
          'Widget 3 standard none',
          'Widget 1 custom none',
          'Widget 1 custom once',
          'Widget 2 custom once',
          'Widget 3 custom none',
        ]);
        expect(inserted['OpportunityLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
          'PricebookEntry:Widget 1 custom once',
          'PricebookEntry:Widget 2 custom once',
          'PricebookEntry:Widget 3 custom none',
          'PricebookEntry:Widget 1 custom none',
        ]);
        expect(inserted['QuoteLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
          'PricebookEntry:Widget 2 custom once',
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('writes products and selling models, their options, prices and lines in that order', async () => {
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);
        platform(orgDeps, inserted);

        await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        const written = Object.keys(inserted);
        const before = (a: string, b: string): boolean => written.indexOf(a) < written.indexOf(b);
        expect(before('Product2', 'ProductSellingModelOption')).toBe(true);
        expect(before('ProductSellingModel', 'ProductSellingModelOption')).toBe(true);
        expect(before('ProductSellingModelOption', 'PricebookEntry')).toBe(true);
        expect(before('PricebookEntry', 'QuoteLineItem')).toBe(true);
        expect(before('PricebookEntry', 'OpportunityLineItem')).toBe(true);
      });

      it('reads no option the user excluded by name, and holds back and names the prices sold under a model', async () => {
        // The run adds the options discovery left out; excluded by name, they
        // came all the same.
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);
        const refused = platform(orgDeps, inserted);
        const read = recordReads(orgDeps);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
            excludedObjects: ['ProductSellingModelOption'],
          },
        );

        expect(read['ProductSellingModelOption']).toBeUndefined();
        expect(progressEvents.filter((e) => e.objectName === 'ProductSellingModelOption')).toEqual(
          [],
        );
        // None was sent for the target to refuse for want of its option.
        expect(refused.filter((r) => r.includes('selling model option'))).toEqual([]);
        expect(
          inserted['PricebookEntry'].filter((r) => r['ProductSellingModelId'] !== undefined),
        ).toEqual([]);
        expect(summary.errors).toContainEqual({
          objectApiName: 'PricebookEntry',
          stage: 'scope',
          failedCount: 2,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: 'ProductSellingModelId → ProductSellingModelOption (2 records)',
              messages: [
                "Not written: a price sold under a selling model needs its product's option " +
                  'for that model, and ProductSellingModelOption is excluded from this run.',
              ],
            },
          ],
        });
      });

      describe('the lines whose price is held back for want of its option', () => {
        // The lines are read before the catalog, which is read last: when the
        // prices sold under a model were held back, the lines that use them
        // had been read and kept. A real run sent them, and the platform
        // refused each for want of its price.
        const heldThroughPrice = (count: number) => ({
          recordSummary: `PricebookEntryId → PricebookEntry (${count} record${count === 1 ? '' : 's'})`,
          messages: [
            'Not written: PricebookEntryId may not be left empty, and the PricebookEntry it ' +
              'names is held back for ProductSellingModelOption, excluded from this run.',
          ],
        });

        it('counts the lines it held back among the failures on the line of a write that failed them all', async () => {
          // "Failed all" said nothing of the two lines held back before the
          // write, which the run counts among the object's failures.
          const { orgDeps, inserted } = fakeOrgs(tables(), fields);
          platform(orgDeps, inserted);
          const insert = orgDeps.insertRecords;
          orgDeps.insertRecords = async (org, object, rows) =>
            object === 'OpportunityLineItem'
              ? rows.map(() => ({
                  id: '',
                  success: false,
                  errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: the period is closed'],
                }))
              : insert(org, object, rows);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
            },
          );

          // How many, as the other lines say it: "2 of them" was said of no total.
          expect(
            progressEvents.filter((e) => e.objectName === 'OpportunityLineItem').pop(),
          ).toMatchObject({
            status: 'error',
            message:
              'Failed all OpportunityLineItem records: 4 failed, 2 of them held back for want ' +
              'of ProductSellingModelOption, excluded from this run',
          });
          expect(summary.errors).toContainEqual(
            expect.objectContaining({ objectApiName: 'OpportunityLineItem', failedCount: 2 }),
          );
          // The four the line says, as the object's reports count them between them.
          expect(
            summary.errors
              .filter((e) => e.objectApiName === 'OpportunityLineItem')
              .reduce((sum, e) => sum + e.failedCount, 0),
          ).toBe(4);
        });

        it('holds back and names the lines whose price it held back, and sends none of them', async () => {
          const { orgDeps, inserted } = fakeOrgs(tables(), fields);
          const refused = platform(orgDeps, inserted);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
            },
          );

          expect(refused).toEqual([]);
          // The lines on the prices from before selling models go in.
          expect(inserted['OpportunityLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
            'PricebookEntry:Widget 3 custom none',
            'PricebookEntry:Widget 1 custom none',
          ]);
          expect(inserted['QuoteLineItem']).toBeUndefined();
          expect(summary.errors).toEqual(
            expect.arrayContaining([
              {
                objectApiName: 'OpportunityLineItem',
                stage: 'scope',
                failedCount: 2,
                attemptedCount: 0,
                samples: [heldThroughPrice(2)],
              },
              {
                objectApiName: 'QuoteLineItem',
                stage: 'scope',
                failedCount: 1,
                attemptedCount: 0,
                samples: [heldThroughPrice(1)],
              },
            ]),
          );
          // Two prices and three lines, read to be cloned and not written, and
          // the product only two of those lines sell.
          expect(summary.failedCount).toBe(6);
          expect(summary.readByObject).toContainEqual({
            objectApiName: 'OpportunityLineItem',
            read: 4,
          });
          // Counted with the failures, as the run's totals and its audit entry
          // count them: said apart as not written, the line read "0 failed".
          expect(
            progressEvents.find(
              (e) => e.objectName === 'OpportunityLineItem' && e.status === 'done',
            )?.message,
          ).toBe(
            'Completed OpportunityLineItem: 2 succeeded, 2 failed, 2 of them held back for want ' +
              'of ProductSellingModelOption, excluded from this run',
          );
        });

        it('reads no product only the lines it held back sell, and names it with them', async () => {
          // The second widget is sold on a line and a quote line, both priced
          // under the one-time model: held back, they were all that named it,
          // and it was read with the catalog and written for nothing.
          const { orgDeps, inserted } = fakeOrgs(tables(), fields);
          const refused = platform(orgDeps, inserted);
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
            },
          );

          expect(refused).toEqual([]);
          expect(read['Product2']).toEqual(new Set([product(1), product(3)]));
          expect(inserted['Product2'].map((r) => r['Name'])).toEqual(['Widget 1', 'Widget 3']);
          expect(summary.errors).toContainEqual({
            objectApiName: 'Product2',
            stage: 'scope',
            failedCount: 1,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: 'named by OpportunityLineItem.Product2Id (1 record)',
                messages: [
                  'Not written: the only records that name it are OpportunityLineItem records ' +
                    'held back for ProductSellingModelOption, excluded from this run.',
                ],
              },
            ],
          });
          expect(summary.readByObject).toContainEqual({ objectApiName: 'Product2', read: 3 });
        });

        describe('what the line of the products says of the one it leaves out', () => {
          // A product needs no option: the lines held back for want of their
          // price's were all that named it. The line said it was "not
          // written without ProductSellingModelOption", as it says of a price
          // that needs one, where its errors said it exactly.
          const NAMED_ONLY =
            'held back, named only by records held back for ProductSellingModelOption, ' +
            'excluded from this run';
          const optionsExcluded = {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
            excludedObjects: ['ProductSellingModelOption'],
          };

          it('says the only records that named it were held back', async () => {
            const { orgDeps, inserted } = fakeOrgs(tables(), fields);
            platform(orgDeps, inserted);

            await new ForgeExecutor(orgDeps).execute(
              graph(),
              'src',
              'tgt',
              onProgress,
              optionsExcluded,
            );

            expect(
              progressEvents.find((e) => e.objectName === 'Product2' && e.status === 'done')
                ?.message,
            ).toBe(`Completed Product2: 2 succeeded, 1 failed, 1 of them ${NAMED_ONLY}`);
          });

          it('says it in a dry run too', async () => {
            const { orgDeps } = fakeOrgs(tables(), fields);

            await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, {
              ...optionsExcluded,
              dryRun: true,
            });

            // Counted as failed by the dry run too, which says so.
            expect(progressEvents.map((e) => e.message)).toContain(
              `[dry-run] Product2: 2 record(s) would be inserted, 1 failed, ${NAMED_ONLY}`,
            );
          });

          it('says each reason apart when it also holds back products that need an object excluded', async () => {
            // Every widget but the second belongs to a region the user left
            // out, and cannot be written without it.
            const REGION = 'a0R000000000001AAA';
            const base = tables();
            const { orgDeps } = fakeOrgs(
              {
                ...base,
                Product2: base.Product2.map((row) =>
                  row['Name'] === 'Widget 2' ? row : { ...row, Region__c: REGION },
                ),
              },
              {
                ...fields,
                Product2: [...fields.Product2, lookup('Region__c', 'Region__c', true)],
              },
            );

            const summary = await new ForgeExecutor(orgDeps).execute(
              graph(),
              'src',
              'tgt',
              onProgress,
              {
                ...optionsExcluded,
                excludedObjects: ['ProductSellingModelOption', 'Region__c'],
                dryRun: true,
              },
            );

            expect(progressEvents.map((e) => e.message)).toContain(
              'Held back Product2, nothing written, 3 failed: 2 of its records need Region__c, ' +
                'and the only records that name the rest are held back for ' +
                'ProductSellingModelOption, excluded from this run. Objects that cannot be ' +
                'written without it will be skipped.',
            );
            // The three the line says, as its errors count them.
            expect(summary.errors).toContainEqual(
              expect.objectContaining({ objectApiName: 'Product2', failedCount: 3 }),
            );
          });
        });

        it('reads and writes such a product after all when a record read after the catalog names it', async () => {
          // A classification's record names the second widget as its default:
          // left out of the catalog's read, it is read by the second one, and
          // is no longer held back.
          const HARDWARE = '11B000000000001AAA';
          const base = tables();
          const { orgDeps, inserted } = fakeOrgs(
            {
              ...base,
              Product2: base.Product2.map((row) => ({ ...row, BasedOnId: HARDWARE })),
              ProductClassification: [{ Id: HARDWARE, Name: 'Hardware' }],
              Classification_Default__c: [
                {
                  Id: 'a0C000000000001AAA',
                  Name: 'Hardware default',
                  Classification__c: HARDWARE,
                  Default_Product__c: product(2),
                },
              ],
            },
            {
              ...fields,
              Product2: [...fields.Product2, lookup('BasedOnId', 'ProductClassification')],
              ProductClassification: [idField, text('Name')],
              Classification_Default__c: [
                idField,
                text('Name'),
                lookup('Classification__c', 'ProductClassification', true),
                lookup('Default_Product__c', 'Product2'),
              ],
            },
          );
          const walked = graph();
          walked.nodes.push(
            makeNode('ProductClassification'),
            makeNode('Classification_Default__c'),
          );
          walked.edges.push(
            edge('ProductClassification', 'Product2'),
            { ...edge('ProductClassification', 'Classification_Default__c'), required: true },
            edge('Product2', 'Classification_Default__c'),
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            walked,
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
            },
          );

          expect(inserted['Product2'].map((r) => r['Name'])).toEqual([
            'Widget 1',
            'Widget 3',
            'Widget 2',
          ]);
          expect(inserted['Classification_Default__c']).toEqual([
            expect.objectContaining({ Default_Product__c: 'Product2:Widget 2' }),
          ]);
          expect(summary.errors.map((e) => e.objectApiName)).not.toContain('Product2');
          // Two prices and three lines, the product counted once, as written.
          expect(summary.failedCount).toBe(5);
          expect(summary.readByObject).toContainEqual({ objectApiName: 'Product2', read: 3 });
        });

        /**
         * The second widget's line, priced from the custom book, which is
         * left in a region, and no standard price: none names the widget in
         * its stead.
         */
        function customBookInARegion() {
          const base = tables();
          return fakeOrgs(
            {
              ...base,
              Pricebook2: base.Pricebook2.map((row) =>
                row['Id'] === CUSTOM ? { ...row, Region__c: 'a0R000000000001AAA' } : row,
              ),
              PricebookEntry: base.PricebookEntry.filter((row) => row['Pricebook2Id'] !== STANDARD),
              OpportunityLineItem: base.OpportunityLineItem.filter(
                (row) => row['Id'] === '00k000000000002AAA',
              ),
              QuoteLineItem: [],
            },
            {
              ...fields,
              Pricebook2: [...fields.Pricebook2, lookup('Region__c', 'Region__c', true)],
            },
          );
        }

        it('holds back, once read, a product the lines that named it were held back after', async () => {
          // The custom book is left in a region the user excluded: held back
          // with the catalog, after the products its prices sell were read.
          // The lines on those prices go with them, and the widget only they
          // sell has nothing left to be written for.
          const { orgDeps, inserted } = customBookInARegion();
          const read = recordReads(orgDeps);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['Region__c'],
            },
          );

          expect(read['Product2']).toEqual(new Set([product(2)]));
          expect(inserted['Product2']).toBeUndefined();
          expect(inserted['OpportunityLineItem']).toBeUndefined();
          // Nor the option that sells it under its model, which needs it.
          expect(inserted['ProductSellingModelOption']).toBeUndefined();
          expect(summary.errors).toContainEqual(
            expect.objectContaining({
              objectApiName: 'Product2',
              failedCount: 1,
              samples: [
                {
                  recordSummary: 'named by PricebookEntry.Product2Id (1 record)',
                  messages: [
                    'Not written: the only records that name it are PricebookEntry ' +
                      'records held back for Region__c, excluded from this run.',
                  ],
                },
              ],
            }),
          );
        });

        it('says in a dry run that the only records naming such a product were held back', async () => {
          // It said the product was "not written without Region__c", which a
          // product does not need.
          const { orgDeps } = customBookInARegion();

          await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
            excludedObjects: ['Region__c'],
            dryRun: true,
          });

          expect(progressEvents.map((e) => e.message)).toContain(
            '[dry-run] Product2: 1 fewer would be inserted, 1 failed, held back, named only by ' +
              'records held back for Region__c, excluded from this run',
          );
        });

        it('takes them off what a dry run would insert, and says so', async () => {
          const { orgDeps, inserted } = fakeOrgs(tables(), fields);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
              dryRun: true,
            },
          );

          expect(inserted).toEqual({});
          const messages = progressEvents.map((e) => e.message);
          // Taken off what it would insert, and counted as failed, as the dry
          // run's totals count them.
          expect(messages).toContain(
            '[dry-run] OpportunityLineItem: 2 fewer would be inserted, 2 failed, held back for ' +
              'want of ProductSellingModelOption, excluded from this run',
          );
          expect(messages).toContain(
            'Held back QuoteLineItem, nothing written, 1 failed: every record needs ' +
              'ProductSellingModelOption, excluded from this run. Objects that cannot be ' +
              'written without it will be skipped.',
          );
          // Every row it read to clone, less the two prices and three lines
          // held back, and the product only those lines sell, never read.
          expect(summary.wouldInsertCount).toBe(
            summary.readByObject.reduce((sum, r) => sum + r.read, 0) - summary.failedCount,
          );
          expect(summary.failedCount).toBe(6);
          expect(summary.errors).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ objectApiName: 'OpportunityLineItem', failedCount: 2 }),
              expect.objectContaining({ objectApiName: 'QuoteLineItem', failedCount: 1 }),
            ]),
          );
        });

        it('names the lines behind prices that were all held back, where it skipped them unsaid', async () => {
          // Every line on a price sold under a model: every price is held
          // back, and the lines came to nothing without a word.
          const onModels = tables();
          onModels['OpportunityLineItem'] = onModels['OpportunityLineItem'].filter(
            (row) => String(row['PricebookEntryId']).slice(12, 13) === '1',
          );
          const { orgDeps, inserted } = fakeOrgs(onModels, fields);
          const refused = platform(orgDeps, inserted);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
            },
          );

          expect(refused).toEqual([]);
          expect(inserted['OpportunityLineItem']).toBeUndefined();
          expect(inserted['PricebookEntry']).toBeUndefined();
          expect(summary.errors).toEqual(
            expect.arrayContaining([
              {
                objectApiName: 'OpportunityLineItem',
                stage: 'scope',
                failedCount: 2,
                attemptedCount: 0,
                samples: [heldThroughPrice(2)],
              },
            ]),
          );
          // Two prices and three lines, and the two products they alone sell.
          expect(summary.failedCount).toBe(7);
        });

        it('says, on the line that holds back the last of the lines, those held back as they were read', async () => {
          // The line of a region the user left out is held back as it is read,
          // the others once their prices are. Said of those alone, the line
          // counted 2 where the run's totals and its audit entry count 3, and
          // no line said the third.
          const onModels = tables();
          onModels['OpportunityLineItem'] = [
            ...onModels['OpportunityLineItem'].filter(
              (row) => String(row['PricebookEntryId']).slice(12, 13) === '1',
            ),
            { ...line('00k000000000006AAA', 3, 'none'), Region__c: 'a0R000000000001AAA' },
          ];
          const { orgDeps, inserted } = fakeOrgs(onModels, {
            ...fields,
            OpportunityLineItem: [
              ...fields.OpportunityLineItem,
              lookup('Region__c', 'Region__c', true),
            ],
          });
          platform(orgDeps, inserted);

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption', 'Region__c'],
            },
          );

          expect(inserted['OpportunityLineItem']).toBeUndefined();
          expect(
            progressEvents.filter((e) => e.objectName === 'OpportunityLineItem').pop(),
          ).toMatchObject({
            status: 'error',
            message:
              'Held back OpportunityLineItem, nothing written, 3 failed: every record needs ' +
              'ProductSellingModelOption, Region__c, excluded from this run. Objects that cannot ' +
              'be written without it will be skipped.',
          });
          expect(summary.errors).toContainEqual(
            expect.objectContaining({ objectApiName: 'OpportunityLineItem', failedCount: 3 }),
          );
        });

        it('holds back what hangs from a line it held back, round after round', async () => {
          // A comment's feed item is posted on the line: it may not be left
          // without it, and neither may the comment without the feed item.
          const feedParent: FieldInfo = {
            ...lookup('ParentId', 'Opportunity', true),
            referenceTo: ['Opportunity', 'OpportunityLineItem', 'Quote'],
          };
          const { orgDeps, inserted } = fakeOrgs(
            {
              ...tables(),
              FeedItem: [
                { Id: '0D5000000000001AAA', Body: 'On the line', ParentId: '00k000000000001AAA' },
                { Id: '0D5000000000002AAA', Body: 'On the deal', ParentId: OPPORTUNITY },
              ],
              FeedComment: [
                {
                  Id: '0D7000000000001AAA',
                  CommentBody: 'Agreed',
                  FeedItemId: '0D5000000000001AAA',
                },
              ],
            },
            {
              ...fields,
              FeedItem: [idField, text('Body'), feedParent],
              FeedComment: [idField, text('CommentBody'), lookup('FeedItemId', 'FeedItem', true)],
            },
          );
          platform(orgDeps, inserted);
          const walked = graph();
          walked.nodes.push(makeNode('FeedItem'), makeNode('FeedComment'));
          walked.edges.push(
            { ...edge('Opportunity', 'FeedItem'), required: true },
            { ...edge('OpportunityLineItem', 'FeedItem'), required: true },
            { ...edge('FeedItem', 'FeedComment'), required: true },
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            walked,
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
            },
          );

          expect(inserted['FeedItem']).toEqual([
            { Body: 'On the deal', ParentId: 'Opportunity:Deal' },
          ]);
          expect(inserted['FeedComment']).toBeUndefined();
          expect(summary.errors).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                objectApiName: 'FeedItem',
                failedCount: 1,
                samples: [
                  {
                    recordSummary: 'ParentId → OpportunityLineItem (1 record)',
                    messages: [
                      'Not written: ParentId may not be left empty, and the ' +
                        'OpportunityLineItem it names is held back for ' +
                        'ProductSellingModelOption, excluded from this run.',
                    ],
                  },
                ],
              }),
              expect.objectContaining({
                objectApiName: 'FeedComment',
                failedCount: 1,
                samples: [
                  expect.objectContaining({
                    recordSummary: 'FeedItemId → FeedItem (1 record)',
                  }),
                ],
              }),
            ]),
          );
        });

        it('holds back no line whose price the run it retries wrote', async () => {
          // In the target already, the prices the exclusion holds back are
          // there for the lines to name: nothing is missing under them.
          const { orgDeps, inserted } = fakeOrgs(tables(), fields);
          const refused = platform(orgDeps, inserted);

          await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
            excludedObjects: ['ProductSellingModelOption'],
            writtenBefore: {
              [price('custom', 'once', 1)]: 'PricebookEntry:Widget 1 custom once',
              [price('custom', 'once', 2)]: 'PricebookEntry:Widget 2 custom once',
            },
          });

          expect(refused).toEqual([]);
          expect(inserted['OpportunityLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
            'PricebookEntry:Widget 1 custom once',
            'PricebookEntry:Widget 2 custom once',
            'PricebookEntry:Widget 3 custom none',
            'PricebookEntry:Widget 1 custom none',
          ]);
          expect(inserted['QuoteLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
            'PricebookEntry:Widget 2 custom once',
          ]);
        });

        /**
         * The products based on a classification whose record names a price
         * no line uses, sold under a model: read by the catalog's second read.
         */
        function aClassificationsDefaultPrice() {
          const HARDWARE = '11B000000000001AAA';
          const base = tables();
          const run = fakeOrgs(
            {
              ...base,
              Product2: base.Product2.map((row) => ({ ...row, BasedOnId: HARDWARE })),
              ProductClassification: [{ Id: HARDWARE, Name: 'Hardware' }],
              Classification_Default__c: [
                {
                  Id: 'a0C000000000001AAA',
                  Name: 'Hardware default',
                  Classification__c: HARDWARE,
                  Default_Price__c: price('custom', 'once', 4),
                },
              ],
            },
            {
              ...fields,
              Product2: [...fields.Product2, lookup('BasedOnId', 'ProductClassification')],
              ProductClassification: [idField, text('Name')],
              Classification_Default__c: [
                idField,
                text('Name'),
                lookup('Classification__c', 'ProductClassification', true),
                lookup('Default_Price__c', 'PricebookEntry'),
              ],
            },
          );
          const walked = graph();
          walked.nodes.push(
            makeNode('ProductClassification'),
            makeNode('Classification_Default__c'),
          );
          walked.edges.push(
            edge('ProductClassification', 'Product2'),
            { ...edge('ProductClassification', 'Classification_Default__c'), required: true },
            edge('PricebookEntry', 'Classification_Default__c'),
          );
          return { ...run, walked };
        }

        it('holds back a price the catalog is read again for, when it is sold under a model', async () => {
          // A classification's record names a price no line uses, read by the
          // catalog's second read: sold under a model whose options were left
          // out, it went to the target, and was refused for want of one.
          const { orgDeps, inserted, walked } = aClassificationsDefaultPrice();
          const refused = platform(orgDeps, inserted);

          const summary = await new ForgeExecutor(orgDeps).execute(
            walked,
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
            },
          );

          expect(refused).toEqual([]);
          expect(
            (inserted['PricebookEntry'] ?? []).filter((r) => r['ProductSellingModelId']),
          ).toEqual([]);
          // The two prices its lines use, and the one the record names.
          expect(summary.errors).toContainEqual(
            expect.objectContaining({ objectApiName: 'PricebookEntry', failedCount: 3 }),
          );
        });

        it('says in a dry run that the prices its reads hold back failed, as its totals count them', async () => {
          // Said as not written — "1 more not written without" — they read as
          // rows that had not failed, where the dry run counts them failed.
          const { orgDeps, walked } = aClassificationsDefaultPrice();

          const summary = await new ForgeExecutor(orgDeps).execute(
            walked,
            'src',
            'tgt',
            onProgress,
            {
              rootRecordId: OPPORTUNITY,
              rootObjectApiName: 'Opportunity',
              excludedObjects: ['ProductSellingModelOption'],
              dryRun: true,
            },
          );

          expect(
            progressEvents
              .map((e) => e.message)
              .filter((message) => message.startsWith('[dry-run] PricebookEntry: ')),
          ).toEqual([
            '[dry-run] PricebookEntry: 4 record(s) would be inserted, 2 failed, held back for ' +
              'want of ProductSellingModelOption, excluded from this run',
            '[dry-run] PricebookEntry: 0 more record(s) would be inserted, named by records read ' +
              'after the catalog, 1 more failed, held back for want of ProductSellingModelOption, ' +
              'excluded from this run',
          ]);
          expect(summary.errors).toContainEqual(
            expect.objectContaining({ objectApiName: 'PricebookEntry', failedCount: 3 }),
          );
        });

        it('holds back a feed item on a record of an object the user excluded, in a run of whole tables', async () => {
          // A feed item's parent can be any of many objects, one of them left
          // out: the item was sent without it, and refused.
          const feedParent: FieldInfo = {
            ...lookup('ParentId', 'Opportunity', true),
            referenceTo: ['Opportunity', 'Quote'],
          };
          const rows: Record<string, FakeRow[]> = {
            Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal' }],
            Quote: [{ Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY }],
            FeedItem: [
              { Id: '0D5000000000001AAA', Body: 'On the deal', ParentId: OPPORTUNITY },
              { Id: '0D5000000000002AAA', Body: 'On the offer', ParentId: QUOTE },
            ],
          };
          const { orgDeps, inserted } = fakeOrgs(rows, {
            Opportunity: [idField, text('Name')],
            Quote: [idField, text('Name'), lookup('OpportunityId', 'Opportunity')],
            FeedItem: [idField, text('Body'), feedParent],
          });
          orgDeps.queryRecords = async (_org, soql) => {
            const whole = /^SELECT .+ FROM (\w+)$/.exec(soql);
            return whole ? [...(rows[whole[1]] ?? [])] : selectRows(rows, soql);
          };
          const prefixes: Record<string, string> = { Opportunity: '006', Quote: '0Q0' };
          orgDeps.describeObject = async (_org, object) => ({
            keyPrefix: prefixes[object] ?? null,
            recordTypes: [],
          });
          const whole = makeGraph(
            [makeNode('Opportunity'), makeNode('Quote'), makeNode('FeedItem')],
            [
              edge('Opportunity', 'Quote'),
              { ...edge('Opportunity', 'FeedItem'), required: true },
              { ...edge('Quote', 'FeedItem'), required: true },
            ],
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            whole,
            'src',
            'tgt',
            onProgress,
            { excludedObjects: ['Quote'] },
          );

          expect(inserted['Quote']).toBeUndefined();
          expect(inserted['FeedItem']).toEqual([
            { Body: 'On the deal', ParentId: 'Opportunity:Deal' },
          ]);
          expect(summary.errors).toContainEqual({
            objectApiName: 'FeedItem',
            stage: 'scope',
            failedCount: 1,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: 'ParentId → Quote (1 record)',
                messages: [
                  'Not written: ParentId may not be left empty, and Quote is excluded from this run.',
                ],
              },
            ],
          });
        });
      });

      it('joins the products its lines name to their selling models when the account supplies products', async () => {
        // A product naming the opportunity's account as its supplier is a
        // child of the account. Read under the account at its turn, and not
        // again, the products were the ones the account supplies — none here —
        // so no option joined a product the prices name to its selling model,
        // every price was refused for want of its product, and every line went
        // with them.
        const { orgDeps, inserted } = fakeOrgs(
          {
            ...tables(),
            Account: [{ Id: ACCOUNT, Name: 'Acme' }],
            Opportunity: tables().Opportunity.map((row) => ({ ...row, AccountId: ACCOUNT })),
            Product2: tables().Product2.map((row) => ({ ...row, Supplier__c: null })),
          },
          {
            ...fields,
            Account: [idField, text('Name')],
            Opportunity: [...fields['Opportunity'], lookup('AccountId', 'Account')],
            Product2: [...fields['Product2'], lookup('Supplier__c', 'Account')],
          },
        );
        const refused = platform(orgDeps, inserted);
        const walked = graph();
        walked.nodes.push(makeNode('Account'));
        walked.edges.push(edge('Account', 'Opportunity'), edge('Account', 'Product2'));

        const summary = await new ForgeExecutor(orgDeps).execute(walked, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        expect(refused).toEqual([]);
        expect(inserted['ProductSellingModelOption']).toHaveLength(3);
        expect(inserted['PricebookEntry']).toHaveLength(8);
        expect(inserted['OpportunityLineItem']).toHaveLength(4);
        expect(inserted['QuoteLineItem']).toHaveLength(1);
        expect(summary.errors).toEqual([]);
      });

      it('reads none of the prices sold under a selling model its lines name', async () => {
        // A deeper graph walks the selling model, whose prices are its
        // children, and a quote line names it before any price is read. Read
        // as any parent in scope is, the one-time model of a real org would
        // have brought its 275 prices.
        const { orgDeps, inserted } = fakeOrgs(
          {
            ...tables(),
            QuoteLineItem: tables().QuoteLineItem.map((row) => ({
              ...row,
              ProductSellingModelId: ONE_TIME,
            })),
          },
          {
            ...fields,
            QuoteLineItem: [
              ...fields.QuoteLineItem,
              lookup('ProductSellingModelId', 'ProductSellingModel'),
            ],
          },
        );
        platform(orgDeps, inserted);
        const read = recordReads(orgDeps);
        const walked = graph();
        walked.edges.push(edge('ProductSellingModel', 'PricebookEntry'));

        const summary = await new ForgeExecutor(orgDeps).execute(walked, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        // Nothing of the fourth widget, sold under the same model.
        expect([...read['PricebookEntry']].filter((id) => id.endsWith('40AAA'))).toEqual([]);
        expect(inserted['PricebookEntry']).toHaveLength(8);
        expect(summary.errors).toEqual([]);
      });

      it('clones the catalog in a run that reads whole tables, options and order included', async () => {
        // No record to start from: every object is read whole and written as
        // soon as it is read, in one order settled before the first read. A
        // quote line met before the prices, the prices before their products,
        // and no option in the graph: every price was refused.
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);
        const everyRow = tables();
        const query = orgDeps.queryRecords;
        orgDeps.queryRecords = async (org, soql, onTruncated) => {
          const whole = /^SELECT .+ FROM (\w+)$/.exec(soql);
          return whole ? [...(everyRow[whole[1]] ?? [])] : query(org, soql, onTruncated);
        };
        const refused = platform(orgDeps, inserted);
        const graph = makeGraph(
          [
            makeNode('Quote'),
            makeNode('QuoteLineItem'),
            makeNode('Pricebook2'),
            makeNode('PricebookEntry'),
            makeNode('Product2'),
            makeNode('ProductSellingModel'),
          ],
          [
            { ...edge('Quote', 'QuoteLineItem'), required: true },
            edge('Pricebook2', 'PricebookEntry'),
          ],
        );

        const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress);

        expect(refused).toEqual([]);
        expect(inserted['ProductSellingModelOption']).toHaveLength(5);
        expect(inserted['PricebookEntry']).toHaveLength(18);
        expect(inserted['QuoteLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
          'PricebookEntry:Widget 2 custom once',
        ]);
        const written = Object.keys(inserted);
        expect(written.indexOf('ProductSellingModelOption')).toBeLessThan(
          written.indexOf('PricebookEntry'),
        );
        expect(written.indexOf('PricebookEntry')).toBeLessThan(written.indexOf('QuoteLineItem'));
        expect(summary.errors).toEqual([]);
      });

      it('brings with a price a record read after the catalog names the option its product is sold under', async () => {
        // The fourth widget is sold on another deal only. A classification's
        // record names its price: read again for it, the catalog brings the
        // widget, its standard price, and the option that sells it under the
        // one-time model, which the platform takes no price without.
        const HARDWARE = '11B000000000001AAA';
        const base = tables();
        const { orgDeps, inserted } = fakeOrgs(
          {
            ...base,
            Product2: base.Product2.map((row) => ({ ...row, BasedOnId: HARDWARE })),
            ProductClassification: [{ Id: HARDWARE, Name: 'Hardware' }],
            Classification_Default__c: [
              {
                Id: 'a0C000000000001AAA',
                Name: 'Hardware default',
                Classification__c: HARDWARE,
                Default_Price__c: price('custom', 'once', 4),
              },
            ],
          },
          {
            ...fields,
            Product2: [...fields.Product2, lookup('BasedOnId', 'ProductClassification')],
            ProductClassification: [idField, text('Name')],
            Classification_Default__c: [
              idField,
              text('Name'),
              lookup('Classification__c', 'ProductClassification', true),
              lookup('Default_Price__c', 'PricebookEntry'),
            ],
          },
        );
        const refused = platform(orgDeps, inserted);
        const walked = graph();
        walked.nodes.push(makeNode('ProductClassification'), makeNode('Classification_Default__c'));
        walked.edges.push(
          edge('ProductClassification', 'Product2'),
          { ...edge('ProductClassification', 'Classification_Default__c'), required: true },
          edge('PricebookEntry', 'Classification_Default__c'),
        );

        const summary = await new ForgeExecutor(orgDeps).execute(walked, 'src', 'tgt', onProgress, {
          rootRecordId: OPPORTUNITY,
          rootObjectApiName: 'Opportunity',
        });

        expect(refused).toEqual([]);
        expect(inserted['ProductSellingModelOption'].map((r) => r['Product2Id'])).toEqual([
          'Product2:Widget 1',
          'Product2:Widget 2',
          'Product2:Widget 3',
          'Product2:Widget 4',
        ]);
        expect(inserted['Classification_Default__c']).toEqual([
          {
            Name: 'Hardware default',
            Classification__c: 'ProductClassification:Hardware',
            Default_Price__c: 'PricebookEntry:Widget 4 custom once',
          },
        ]);
        expect(summary.errors).toEqual([]);
      });

      it('names the options it would write in a dry run', async () => {
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          {
            rootRecordId: OPPORTUNITY,
            rootObjectApiName: 'Opportunity',
            dryRun: true,
          },
        );

        expect(inserted).toEqual({});
        expect(progressEvents.map((e) => e.message)).toContain(
          '[dry-run] ProductSellingModelOption: 3 record(s) would be inserted',
        );
        expect(summary.errors).toEqual([]);
      });

      describe('when discovery stopped before the catalog', () => {
        /**
         * The graph the default cap of fifty objects left around an
         * opportunity: its book, its quote and its lines, and none of the
         * prices they name. Discovery drew the edge from a price to the line
         * whose lookups it walked, and never reached the price.
         */
        function cappedGraph(): ForgeGraph {
          return makeGraph(
            [
              makeNode('Opportunity'),
              makeNode('Pricebook2'),
              makeNode('Quote'),
              makeNode('QuoteLineItem'),
              makeNode('OpportunityLineItem'),
            ],
            [
              edge('Pricebook2', 'Opportunity'),
              edge('Opportunity', 'Quote'),
              { ...edge('Quote', 'QuoteLineItem'), required: true },
              edge('Opportunity', 'OpportunityLineItem'),
              { ...edge('PricebookEntry', 'OpportunityLineItem'), required: true },
            ],
          );
        }
        const rooted = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

        it('clones the prices its lines use, with their products, selling models and options', async () => {
          // Run for real at the default cap: the clone read three line items
          // and not one of their prices, and a real run would have sent every
          // line without the price the platform refuses a line without.
          const { orgDeps, inserted } = fakeOrgs(tables(), fields);
          const refused = platform(orgDeps, inserted);

          const summary = await new ForgeExecutor(orgDeps).execute(
            cappedGraph(),
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(refused).toEqual([]);
          expect(inserted['Product2'].map((r) => r['Name'])).toEqual([
            'Widget 1',
            'Widget 2',
            'Widget 3',
          ]);
          expect(inserted['ProductSellingModel'].map((r) => r['Name'])).toEqual(['One time']);
          expect(inserted['ProductSellingModelOption']).toHaveLength(3);
          expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
            'Widget 1 standard none',
            'Widget 1 standard once',
            'Widget 2 standard once',
            'Widget 3 standard none',
            'Widget 1 custom none',
            'Widget 1 custom once',
            'Widget 2 custom once',
            'Widget 3 custom none',
          ]);
          expect(inserted['OpportunityLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
            'PricebookEntry:Widget 1 custom once',
            'PricebookEntry:Widget 2 custom once',
            'PricebookEntry:Widget 3 custom none',
            'PricebookEntry:Widget 1 custom none',
          ]);
          expect(inserted['QuoteLineItem'].map((r) => r['PricebookEntryId'])).toEqual([
            'PricebookEntry:Widget 2 custom once',
          ]);
          // The standard book is matched, as in a graph that reached it.
          expect(inserted['Pricebook2'].map((r) => r['Name'])).toEqual(['Custom']);
          expect(summary.errors).toEqual([]);
        });

        it('says in a dry run the prices, products and selling models a real run writes', async () => {
          const { orgDeps, inserted } = fakeOrgs(tables(), fields);

          const summary = await new ForgeExecutor(orgDeps).execute(
            cappedGraph(),
            'src',
            'tgt',
            onProgress,
            { ...rooted, dryRun: true },
          );

          expect(inserted).toEqual({});
          expect(progressEvents.map((e) => e.message)).toEqual(
            expect.arrayContaining([
              '[dry-run] PricebookEntry: 8 record(s) would be inserted',
              '[dry-run] Product2: 3 record(s) would be inserted',
              '[dry-run] ProductSellingModel: 1 record(s) would be inserted',
              '[dry-run] ProductSellingModelOption: 3 record(s) would be inserted',
            ]),
          );
          expect(summary.errors).toEqual([]);
        });

        it('leaves out an object of the catalog the graph holds and leaves out', async () => {
          // Prices unchecked, or empty in the whole org: the selling models
          // are reached through them alone, and stay out with them.
          const { orgDeps } = fakeOrgs(tables(), fields);
          const read = recordReads(orgDeps);
          const withoutPrices = cappedGraph();
          withoutPrices.nodes.push(makeNode('PricebookEntry', { included: false }));

          await new ForgeExecutor(orgDeps).execute(withoutPrices, 'src', 'tgt', onProgress, {
            ...rooted,
            dryRun: true,
          });

          expect(read['PricebookEntry']).toBeUndefined();
          expect(read['ProductSellingModel']).toBeUndefined();
          // A quote line cannot be written without its product, which comes:
          // read, as the catalog is, by what the lines name.
          expect(read['Product2']).toEqual(new Set([1, 2, 3].map(product)));
        });

        describe('when the user excluded the prices by name', () => {
          /** What the run says of a line held back for the prices left out. */
          const WITHOUT_PRICE =
            'Not written: PricebookEntryId may not be left empty, and PricebookEntry is ' +
            'excluded from this run.';
          /** The reports of the lines held back, whichever object the run read first. */
          const linesHeldBack = [
            {
              objectApiName: 'OpportunityLineItem',
              stage: 'scope',
              failedCount: 4,
              attemptedCount: 0,
              samples: [
                {
                  recordSummary: 'PricebookEntryId → PricebookEntry (4 records)',
                  messages: [WITHOUT_PRICE],
                },
              ],
            },
            {
              objectApiName: 'QuoteLineItem',
              stage: 'scope',
              failedCount: 1,
              attemptedCount: 0,
              samples: [
                {
                  recordSummary: 'PricebookEntryId → PricebookEntry (1 record)',
                  messages: [WITHOUT_PRICE],
                },
              ],
            },
          ];

          it('reads none of them where discovery stopped before them, and says which lines they leave unwritten', async () => {
            // Excluded on the graph's node alone, an object discovery never
            // reached was no exclusion: the run added the prices all the same.
            const { orgDeps, inserted } = fakeOrgs(tables(), fields);
            const refused = platform(orgDeps, inserted);
            const read = recordReads(orgDeps);

            const summary = await new ForgeExecutor(orgDeps).execute(
              cappedGraph(),
              'src',
              'tgt',
              onProgress,
              { ...rooted, excludedObjects: ['PricebookEntry'] },
            );

            expect(read['PricebookEntry']).toBeUndefined();
            // Not added to the run at all: no turn, not even one out of scope.
            expect(progressEvents.filter((e) => e.objectName === 'PricebookEntry')).toEqual([]);
            expect(read['ProductSellingModel']).toBeUndefined();
            // The quote line that names its product is held back: its
            // product is not read for it.
            expect(read['Product2']).toBeUndefined();
            expect(inserted['OpportunityLineItem']).toBeUndefined();
            expect(inserted['QuoteLineItem']).toBeUndefined();
            // Nothing was sent that the target refuses a line without.
            expect(refused).toEqual([]);
            expect(inserted['Opportunity'].map((r) => r['Name'])).toEqual(['Deal']);
            expect(summary.errors).toHaveLength(2);
            expect(summary.errors).toEqual(expect.arrayContaining(linesHeldBack));
            expect(summary.failedCount).toBe(5);
            // Read to be cloned, and not written: counted among what was read.
            expect(summary.readByObject).toContainEqual({
              objectApiName: 'OpportunityLineItem',
              read: 4,
            });
          });

          it('says in a dry run which lines a real run could not write', async () => {
            const { orgDeps, inserted } = fakeOrgs(tables(), fields);

            const summary = await new ForgeExecutor(orgDeps).execute(
              cappedGraph(),
              'src',
              'tgt',
              onProgress,
              { ...rooted, dryRun: true, excludedObjects: ['PricebookEntry'] },
            );

            expect(inserted).toEqual({});
            const messages = progressEvents.map((e) => e.message);
            // Each line says as many failed as the object's report counts.
            expect(messages).toEqual(
              expect.arrayContaining([
                'Held back OpportunityLineItem, nothing written, 4 failed: every record needs ' +
                  'PricebookEntry, excluded from this run. Objects that cannot be written ' +
                  'without it will be skipped.',
                'Held back QuoteLineItem, nothing written, 1 failed: every record needs ' +
                  'PricebookEntry, excluded from this run. Objects that cannot be written ' +
                  'without it will be skipped.',
              ]),
            );
            expect(messages.some((m) => m?.startsWith('[dry-run] PricebookEntry'))).toBe(false);
            expect(summary.errors).toEqual(expect.arrayContaining(linesHeldBack));
            // The opportunity, its quote and its book: none of the lines.
            expect(summary.wouldInsertCount).toBe(3);
          });

          it('leaves out the node of them the graph holds, as it leaves out the others', async () => {
            const { orgDeps, inserted } = fakeOrgs(tables(), fields);
            const refused = platform(orgDeps, inserted);
            const read = recordReads(orgDeps);

            const summary = await new ForgeExecutor(orgDeps).execute(
              graph(),
              'src',
              'tgt',
              onProgress,
              { ...rooted, excludedObjects: ['PricebookEntry'] },
            );

            expect(read['PricebookEntry']).toBeUndefined();
            expect(progressEvents.find((e) => e.objectName === 'PricebookEntry')?.message).toBe(
              'Skipped PricebookEntry (excluded)',
            );
            expect(inserted['OpportunityLineItem']).toBeUndefined();
            expect(refused).toEqual([]);
            expect(summary.errors).toEqual(expect.arrayContaining(linesHeldBack));
          });
        });

        it('brings nothing of the catalog through a lookup that can name several objects', async () => {
          // A feed item's parent can be a product or a price, and says nothing
          // of which: its rows name what they name.
          const feedParent: FieldInfo = {
            ...lookup('ParentId', 'Opportunity', true),
            referenceTo: ['Opportunity', 'Product2', 'PricebookEntry'],
          };
          const { orgDeps } = fakeOrgs(
            {
              ...tables(),
              FeedItem: [{ Id: '0D5000000000001AAA', Body: 'On the deal', ParentId: OPPORTUNITY }],
            },
            { ...fields, FeedItem: [idField, text('Body'), feedParent] },
          );
          const read = recordReads(orgDeps);
          const graph = makeGraph(
            [makeNode('Opportunity'), makeNode('FeedItem')],
            [{ ...edge('Opportunity', 'FeedItem'), type: 'master-detail', required: true }],
          );

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
            ...rooted,
            dryRun: true,
          });

          expect(Object.keys(read).sort()).toEqual(['FeedItem', 'Opportunity']);
          expect(
            progressEvents.filter(
              (e) => e.objectName !== 'Opportunity' && e.objectName !== 'FeedItem',
            ),
          ).toEqual([]);
        });

        it('prices the items it brings for an order it activates, when no other record names the catalog', async () => {
          // The items come for the order's status, and a price is what an
          // item cannot be written without: the fourth widget is sold on no
          // line of this opportunity, only on its order.
          const ORDER = '801000000000001AAA';
          const { orgDeps, inserted, updated } = fakeOrgs(
            {
              ...tables(),
              Order: [{ Id: ORDER, Name: 'Order', Opportunity__c: OPPORTUNITY, Status: 'Live' }],
              OrderItem: [
                {
                  Id: '802000000000001AAA',
                  Description: 'Item',
                  OrderId: ORDER,
                  PricebookEntryId: price('custom', 'once', 4),
                  Product2Id: product(4),
                },
              ],
            },
            {
              ...fields,
              Order: [
                idField,
                text('Name'),
                lookup('Opportunity__c', 'Opportunity'),
                text('Status'),
              ],
              OrderItem: [
                idField,
                text('Description'),
                lookup('OrderId', 'Order', true),
                lookup('PricebookEntryId', 'PricebookEntry', true),
                lookup('Product2Id', 'Product2'),
              ],
            },
          );
          const refused = platform(orgDeps, inserted);
          const query = orgDeps.queryRecords;
          orgDeps.queryRecords = async (org, soql, onTruncated) =>
            soql === 'SELECT ApiName, StatusCode FROM OrderStatus'
              ? [
                  { ApiName: 'Open', StatusCode: 'Draft' },
                  { ApiName: 'Live', StatusCode: 'Activated' },
                ]
              : query(org, soql, onTruncated);
          const graph = makeGraph(
            [makeNode('Opportunity'), makeNode('Order')],
            [edge('Opportunity', 'Order')],
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            rooted,
          );

          expect(refused).toEqual([]);
          expect(inserted['Product2'].map((r) => r['Name'])).toEqual(['Widget 4']);
          expect(inserted['ProductSellingModelOption']).toHaveLength(1);
          expect(inserted['PricebookEntry'].map((r) => r['Name'])).toEqual([
            'Widget 4 standard once',
            'Widget 4 custom once',
          ]);
          expect(inserted['OrderItem']).toEqual([
            {
              Description: 'Item',
              OrderId: 'Order:Order',
              PricebookEntryId: 'PricebookEntry:Widget 4 custom once',
              Product2Id: 'Product2:Widget 4',
            },
          ]);
          expect(updated).toContainEqual({
            object: 'Order',
            rows: [{ Id: 'Order:Order', Status: 'Live' }],
          });
          expect(summary.errors).toEqual([]);
        });

        describe('an order whose items the excluded prices leave unwritten', () => {
          const ORDER = '801000000000001AAA';
          /** The opportunity's activated order, and the item the fourth widget is sold on. */
          function activatedOrderOfTheDeal() {
            const orgs = fakeOrgs(
              {
                ...tables(),
                Order: [{ Id: ORDER, Name: 'Order', Opportunity__c: OPPORTUNITY, Status: 'Live' }],
                OrderItem: [
                  {
                    Id: '802000000000001AAA',
                    Description: 'Item',
                    OrderId: ORDER,
                    PricebookEntryId: price('custom', 'once', 4),
                    Product2Id: product(4),
                  },
                ],
              },
              {
                ...fields,
                Order: [
                  idField,
                  text('Name'),
                  lookup('Opportunity__c', 'Opportunity'),
                  text('Status'),
                ],
                OrderItem: [
                  idField,
                  text('Description'),
                  lookup('OrderId', 'Order', true),
                  lookup('PricebookEntryId', 'PricebookEntry', true),
                  lookup('Product2Id', 'Product2'),
                ],
              },
            );
            const refused = platform(orgs.orgDeps, orgs.inserted);
            const query = orgs.orgDeps.queryRecords;
            orgs.orgDeps.queryRecords = async (org, soql, onTruncated) =>
              soql === 'SELECT ApiName, StatusCode FROM OrderStatus'
                ? [
                    { ApiName: 'Open', StatusCode: 'Draft' },
                    { ApiName: 'Live', StatusCode: 'Activated' },
                  ]
                : query(org, soql, onTruncated);
            const graph = makeGraph(
              [makeNode('Opportunity'), makeNode('Order')],
              [edge('Opportunity', 'Order')],
            );
            return { ...orgs, refused, graph };
          }
          /** What the run says of the order, named as `named`. */
          const leftADraft = (named: string) => ({
            objectApiName: 'Order',
            stage: 'insert',
            failedCount: 1,
            attemptedCount: 1,
            samples: [
              {
                recordSummary: `Order ${named} Status=Live`,
                messages: [
                  'Left a draft: the platform gives Order this status only with OrderItem ' +
                    'records under it, and none of its OrderItem records can be written ' +
                    'without PricebookEntry, which is excluded from this run.',
                ],
              },
            ],
            leftDraftAsAsked: true,
          });

          it('writes the order a draft and says so, instead of asking the target to activate it with nothing on it', async () => {
            const { orgDeps, inserted, updated, refused, graph } = activatedOrderOfTheDeal();

            const summary = await new ForgeExecutor(orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              { ...rooted, excludedObjects: ['PricebookEntry'] },
            );

            expect(refused).toEqual([]);
            expect(inserted['OrderItem']).toBeUndefined();
            expect(inserted['Order']).toEqual([
              { Name: 'Order', Opportunity__c: 'Opportunity:Deal', Status: 'Open' },
            ]);
            expect(updated).toEqual([]);
            // Besides the opportunity's price book, which no price brings.
            expect(summary.errors).toEqual(
              expect.arrayContaining([
                leftADraft('Order:Order'),
                expect.objectContaining({ objectApiName: 'OrderItem', failedCount: 1 }),
              ]),
            );
          });

          it('says in a dry run which order a real run leaves a draft', async () => {
            const { orgDeps, graph } = activatedOrderOfTheDeal();

            const summary = await new ForgeExecutor(orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              { ...rooted, dryRun: true, excludedObjects: ['PricebookEntry'] },
            );

            // What the real run says, the opportunity's price book included,
            // the order named as it was read.
            expect(summary.errors).toEqual(
              expect.arrayContaining([
                leftADraft(ORDER),
                expect.objectContaining({ objectApiName: 'OrderItem', failedCount: 1 }),
              ]),
            );
          });
        });
      });
    });

    describe('a required lookup that can point at several objects', () => {
      const OPPORTUNITY = '006000000000001AAA';
      const QUOTE = '0Q0000000000001AAA';
      const OTHER_QUOTE = '0Q0000000000002AAA';
      const DEAL_POST = '0D5000000000001AAA';
      const QUOTE_POST = '0D5000000000002AAA';
      /** The source org's key prefixes, as the describe the run holds of each object gives them. */
      const KEY_PREFIXES: Record<string, string> = {
        Account: '001',
        Opportunity: '006',
        Quote: '0Q0',
        QuoteLineItem: '0QL',
        FeedItem: '0D5',
        FeedComment: '0D7',
      };
      /** A feed item's parent: it may not be left empty, and it can be one of several objects. */
      const feedParent: FieldInfo = {
        name: 'ParentId',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account', 'Opportunity', 'Quote'],
        nillable: false,
      };
      const fields: Record<string, FieldInfo[]> = {
        Opportunity: [idField, text('Name')],
        Quote: [idField, text('Name'), lookup('OpportunityId', 'Opportunity')],
        QuoteLineItem: [idField, text('Description'), lookup('QuoteId', 'Quote', true)],
        FeedItem: [idField, text('Body'), feedParent],
        FeedComment: [idField, text('CommentBody'), lookup('FeedItemId', 'FeedItem', true)],
      };
      const tables = (): Record<string, FakeRow[]> => ({
        Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal' }],
        Quote: [
          { Id: QUOTE, Name: 'First', OpportunityId: OPPORTUNITY },
          { Id: OTHER_QUOTE, Name: 'Second', OpportunityId: OPPORTUNITY },
        ],
        QuoteLineItem: [{ Id: '0QL000000000001AAA', Description: 'Line', QuoteId: QUOTE }],
        FeedItem: [
          { Id: DEAL_POST, Body: 'On the deal', ParentId: OPPORTUNITY },
          { Id: QUOTE_POST, Body: 'On the first quote', ParentId: QUOTE },
          { Id: '0D5000000000003AAA', Body: 'On the second quote', ParentId: OTHER_QUOTE },
        ],
        FeedComment: [{ Id: '0D7000000000001AAA', CommentBody: 'Reply', FeedItemId: QUOTE_POST }],
      });
      /**
       * The graph discovery draws around an opportunity. A feed item's parent
       * gets an edge from each object it can name, master-detail because the
       * parent's side deletes its feed with it, and required because the field
       * is: what the target describes of a real org.
       */
      const graph = (): ForgeGraph =>
        makeGraph(
          [
            makeNode('Opportunity'),
            makeNode('Quote'),
            makeNode('QuoteLineItem'),
            makeNode('FeedItem'),
            makeNode('FeedComment'),
          ],
          [
            edge('Opportunity', 'Quote'),
            { ...edge('Quote', 'QuoteLineItem'), type: 'master-detail', required: true },
            { ...edge('Opportunity', 'FeedItem'), type: 'master-detail', required: true },
            { ...edge('Quote', 'FeedItem'), type: 'master-detail', required: true },
            { ...edge('FeedItem', 'FeedComment'), type: 'master-detail', required: true },
          ],
        );
      const scoped = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

      /**
       * The fake orgs of `tables`, whose target refuses the quotes named, and
       * which describe each object with its key prefix.
       */
      function orgs(refusedQuotes: string[], rows: Record<string, FakeRow[]> = tables()) {
        const run = fakeOrgs(rows, fields);
        const insert = run.orgDeps.insertRecords;
        run.orgDeps.insertRecords = async (org, object, records) => {
          const results = await insert(org, object, records);
          if (object !== 'Quote') return results;
          return results.map((result, i) =>
            refusedQuotes.includes(String(records[i]['Name']))
              ? {
                  id: '',
                  success: false,
                  errors: ['INVALID_CROSS_REFERENCE_KEY: invalid cross reference id'],
                }
              : result,
          );
        };
        run.orgDeps.describeObject = async (_org, object) => ({
          keyPrefix: KEY_PREFIXES[object] ?? null,
          recordTypes: [],
        });
        return run;
      }

      /** What the target refused each quote named with. */
      const refusedQuotes = (...quotes: string[]): string[] =>
        quotes.map(
          (quote) => `Quote ${quote}: INVALID_CROSS_REFERENCE_KEY: invalid cross reference id`,
        );
      const heldUnderQuotes = (count: number, why: string, refused: string[] = []) => ({
        objectApiName: 'FeedItem',
        stage: 'scope',
        failedCount: count,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: `ParentId → Quote (${count} record${count === 1 ? '' : 's'})`,
            messages: [
              `Not written: ParentId may not be left empty, and the Quote it points at ${why}`,
              ...refused,
            ],
          },
        ],
      });

      it('writes the feed item of the opportunity, and holds back and names those of the quotes the target refused', async () => {
        // Run for real: every quote of the opportunity refused, and not one
        // feed item written, the opportunity's own among them — the parent of
        // a feed item can be any of 216 objects, and one of them had failed.
        const { orgDeps, inserted } = orgs(['First', 'Second']);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['FeedItem']).toEqual([
          { Body: 'On the deal', ParentId: 'Opportunity:Deal' },
        ]);
        expect(summary.errors).toContainEqual(
          heldUnderQuotes(2, 'failed in this run.', refusedQuotes(QUOTE, OTHER_QUOTE)),
        );
        // The reply to the post of the first quote waits for that post.
        expect(inserted['FeedComment'] ?? []).toEqual([]);
        // The two quotes the target refused, the two feed items under them,
        // the reply to the first of these, and the line of the first quote,
        // skipped with the quotes.
        expect(summary.failedCount).toBe(6);
        // Counted with the failures, as the run's totals and its audit entry
        // count them: said apart as not written, the line read "0 failed".
        expect(progressEvents.filter((e) => e.objectName === 'FeedItem').pop()).toMatchObject({
          status: 'done',
          message:
            'Completed FeedItem: 1 succeeded, 2 failed, 2 of them held back for want of their parent',
        });
      });

      it('counts the rows it held back among the failures on the line of a write that mostly failed', async () => {
        // The line counted the rows sent alone, "2/3": the two feed items held
        // back for want of their quote, which the run counts among the
        // object's failures, were on no line of it.
        const rows = tables();
        rows['FeedItem'] = [
          ...rows['FeedItem'],
          { Id: '0D5000000000004AAA', Body: 'Refused once', ParentId: OPPORTUNITY },
          { Id: '0D5000000000005AAA', Body: 'Refused twice', ParentId: OPPORTUNITY },
        ];
        const { orgDeps } = orgs(['First', 'Second'], rows);
        const insert = orgDeps.insertRecords;
        orgDeps.insertRecords = async (org, object, records) => {
          const results = await insert(org, object, records);
          if (object !== 'FeedItem') return results;
          return results.map((result, i) =>
            String(records[i]['Body']).startsWith('Refused')
              ? { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'] }
              : result,
          );
        };

        await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, scoped);

        expect(progressEvents.filter((e) => e.objectName === 'FeedItem').pop()).toMatchObject({
          status: 'error',
          message:
            '4/5 FeedItem records failed (>50%), 2 of them held back for want of their parent ' +
            '— the records that cannot be written without one of those not written are held back',
        });
      });

      it('counts the rows it held back with the failures on the line of a write a cancel stopped', async () => {
        // Said after the rows the cancel kept from the target, as not written,
        // they read as neither sent nor failed, where the run counts them failed.
        const { orgDeps } = orgs(['First', 'Second']);
        const executor = new ForgeExecutor(orgDeps);
        const describe = orgDeps.describeFields;
        orgDeps.describeFields = async (org, object) => {
          if (org === 'tgt' && object === 'FeedItem') executor.abort();
          return describe(org, object);
        };

        const error: unknown = await executor
          .execute(graph(), 'src', 'tgt', onProgress, scoped)
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ForgeAbortedError);
        expect(progressEvents.filter((e) => e.objectName === 'FeedItem').pop()).toMatchObject({
          status: 'stopped',
          message:
            'Stopped FeedItem: 0 succeeded, 2 failed, 2 of them held back for want of their ' +
            'parent, 1 not sent',
        });
      });

      it('still skips an object whose lookup at the failed object names that object alone', async () => {
        const { orgDeps, inserted } = orgs(['First', 'Second']);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['QuoteLineItem']).toBeUndefined();
        expect(summary.skippedCount).toBe(1);
        expect(
          progressEvents.find((e) => e.objectName === 'QuoteLineItem' && e.status === 'skipped')
            ?.message,
        ).toBe('Skipped QuoteLineItem (parent failed): 1 failed');
      });

      it('counts on the line of the object it skips the rows an exclusion held back as they were read', async () => {
        // The second line of the refused quote is in a region the user left
        // out, and was held back as it was read: its report counted it, and
        // the line of the skip that ends the object said 1 failed.
        const rows = tables();
        rows['QuoteLineItem'] = [
          ...rows['QuoteLineItem'],
          {
            Id: '0QL000000000002AAA',
            Description: 'Regional line',
            QuoteId: QUOTE,
            Region__c: 'a0R000000000001AAA',
          },
        ];
        const { orgDeps } = orgs(['First', 'Second'], rows);
        const describe = orgDeps.describeFields;
        orgDeps.describeFields = async (org, object) =>
          object === 'QuoteLineItem'
            ? [...(await describe(org, object)), lookup('Region__c', 'Region__c', true)]
            : describe(org, object);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          { ...scoped, excludedObjects: ['Region__c'] },
        );

        expect(
          progressEvents.find((e) => e.objectName === 'QuoteLineItem' && e.status === 'skipped')
            ?.message,
        ).toBe(
          'Skipped QuoteLineItem (parent failed): 2 failed, 1 of them held back for want of ' +
            'Region__c, excluded from this run',
        );
        // The two the line says, as the object's reports count them between them.
        expect(
          summary.errors
            .filter((e) => e.objectApiName === 'QuoteLineItem')
            .reduce((sum, e) => sum + e.failedCount, 0),
        ).toBe(2);
      });

      it('names the object it skipped among the errors, the rows it had read of it counted as failed', async () => {
        // Said on its line alone, the line of the refused quote was in no
        // report of the run: its history entry and its audit entry left the
        // object out, and its row was in no count, read and never written.
        const { orgDeps } = orgs(['First', 'Second']);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(summary.errors).toContainEqual({
          objectApiName: 'QuoteLineItem',
          stage: 'scope',
          failedCount: 1,
          attemptedCount: 0,
          skipped: true,
          samples: [
            {
              recordSummary: '(node-level skip)',
              messages: [
                'Not written: its records cannot be written without Quote, which failed in this run.',
              ],
            },
          ],
        });
        expect(summary.readByObject).toContainEqual({ objectApiName: 'QuoteLineItem', read: 1 });
      });

      it('only skips an object it read no record of, which lost nothing', async () => {
        const rows = tables();
        rows['QuoteLineItem'] = [];
        const { orgDeps } = orgs(['First', 'Second'], rows);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(summary.skippedCount).toBe(1);
        expect(
          progressEvents.find((e) => e.objectName === 'QuoteLineItem' && e.status === 'skipped')
            ?.message,
        ).toBe('Skipped QuoteLineItem (parent failed)');
        expect(summary.errors.map((e) => e.objectApiName)).not.toContain('QuoteLineItem');
      });

      it('holds back the feed item of the one quote refused, and writes that of the quote written', async () => {
        // One quote of two refused leaves Quote short of failing as a whole:
        // its other quote is there to post on.
        const { orgDeps, inserted } = orgs(['First']);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['FeedItem']).toEqual([
          { Body: 'On the deal', ParentId: 'Opportunity:Deal' },
          { Body: 'On the second quote', ParentId: 'Quote:Second' },
        ]);
        expect(summary.errors).toContainEqual(
          heldUnderQuotes(1, 'was not written by this run.', refusedQuotes(QUOTE)),
        );
      });

      it('holds a feed item back whole when every row points at a parent not written, and skips what cannot do without it', async () => {
        const rows = tables();
        rows['FeedItem'] = rows['FeedItem'].filter((row) => row['ParentId'] !== OPPORTUNITY);
        const { orgDeps, inserted } = orgs(['First', 'Second'], rows);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        // Not even an empty call.
        expect(inserted['FeedItem']).toBeUndefined();
        expect(summary.errors).toContainEqual(
          heldUnderQuotes(2, 'failed in this run.', refusedQuotes(QUOTE, OTHER_QUOTE)),
        );
        // As many failed as its report counts: the line said why, not how many.
        expect(progressEvents.filter((e) => e.objectName === 'FeedItem').pop()).toMatchObject({
          status: 'error',
          message:
            'Held back FeedItem, nothing written, 2 failed: every record points at a parent ' +
            'this run did not write. Objects that cannot be written without it will be skipped.',
        });
        expect(inserted['FeedComment']).toBeUndefined();
        expect(
          progressEvents.find((e) => e.objectName === 'FeedComment' && e.status === 'skipped')
            ?.message,
        ).toBe('Skipped FeedComment (parent failed): 1 failed');
      });

      it('counts with them the feed items an exclusion held back as they were read, and says how many', async () => {
        // A run of whole tables reads the post on an account the user left
        // out, and holds it back as it reads it: in the run's totals and its
        // audit entry, it was on no line, the node ending on this one.
        const { orgDeps, inserted } = orgs(['First', 'Second']);
        const everyRow = tables();
        everyRow['FeedItem'] = [
          ...everyRow['FeedItem'].filter((row) => row['ParentId'] !== OPPORTUNITY),
          { Id: '0D5000000000004AAA', Body: 'On the account', ParentId: '001000000000001AAA' },
        ];
        orgDeps.queryRecords = async (_org, soql) => {
          const object = /^SELECT .+ FROM (\w+)$/.exec(soql)?.[1] ?? '';
          return (everyRow[object] ?? []).map((row) => ({ ...row }));
        };

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          { excludedObjects: ['Account'] },
        );

        expect(inserted['FeedItem']).toBeUndefined();
        expect(progressEvents.filter((e) => e.objectName === 'FeedItem').pop()?.message).toBe(
          'Held back FeedItem, nothing written, 3 failed, 1 of them held back for want of ' +
            'Account, excluded from this run: every record points at a parent this run did not ' +
            'write. Objects that cannot be written without it will be skipped.',
        );
        // The three the line says, as the object's reports count them between them.
        expect(
          summary.errors
            .filter((e) => e.objectApiName === 'FeedItem')
            .reduce((sum, e) => sum + e.failedCount, 0),
        ).toBe(3);
      });

      it('decides row by row in a run of whole tables, telling the parents apart by the ids it read', async () => {
        // Written as soon as it is read, a node is asked about its parents
        // before its fields are: the graph's edges alone said a quote had
        // failed. And without `describeObject` the key prefixes come from the
        // rows read.
        const { orgDeps, inserted } = orgs(['First', 'Second']);
        delete orgDeps.describeObject;
        const everyRow = tables();
        orgDeps.queryRecords = async (_org, soql) => {
          const object = /^SELECT .+ FROM (\w+)$/.exec(soql)?.[1] ?? '';
          return (everyRow[object] ?? []).map((row) => ({ ...row }));
        };

        const summary = await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress);

        expect(inserted['FeedItem']).toEqual([
          { Body: 'On the deal', ParentId: 'Opportunity:Deal' },
        ]);
        expect(summary.errors).toContainEqual(
          heldUnderQuotes(2, 'failed in this run.', refusedQuotes(QUOTE, OTHER_QUOTE)),
        );
        expect(
          progressEvents.some((e) => e.objectName === 'FeedItem' && e.status === 'skipped'),
        ).toBe(false);
      });

      it('tells the object of a parent it read nothing of by the key prefix its describe gives', async () => {
        // The quotes' read failed: no id of a quote was read, and the prefix
        // comes from the describe the run holds of Quote.
        const { orgDeps, inserted } = orgs([]);
        const everyRow = tables();
        orgDeps.queryRecords = async (_org, soql) => {
          const object = /^SELECT .+ FROM (\w+)$/.exec(soql)?.[1] ?? '';
          if (object === 'Quote') throw new Error('QUERY_TIMEOUT: the query ran for too long');
          return (everyRow[object] ?? []).map((row) => ({ ...row }));
        };

        const summary = await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress);

        expect(inserted['FeedItem']).toEqual([
          { Body: 'On the deal', ParentId: 'Opportunity:Deal' },
        ]);
        expect(summary.errors).toContainEqual(heldUnderQuotes(2, 'failed in this run.'));
      });

      it('copies the missing parent of a feed item from the object its id belongs to', async () => {
        // The quotes left out of the clone, the feed items posted on them
        // point at parents the run does not write, which expansion copies in.
        // Looked for among the accounts — the first object `ParentId` names —
        // a quote was never found, and its feed item went in without it.
        const { orgDeps, inserted } = orgs([]);
        const everyRow = tables();
        orgDeps.queryRecords = async (_org, soql) => {
          const whole = /^SELECT .+ FROM (\w+)$/.exec(soql)?.[1];
          return whole
            ? (everyRow[whole] ?? []).map((row) => ({ ...row }))
            : selectRows(everyRow, soql);
        };
        const described: string[] = [];
        const describeFields = orgDeps.describeFields;
        orgDeps.describeFields = async (org, object) => {
          described.push(object);
          return describeFields(org, object);
        };
        const describeObject = orgDeps.describeObject;
        orgDeps.describeObject = async (org, object) => {
          described.push(object);
          return describeObject!(org, object);
        };
        const withoutQuotes = graph();
        withoutQuotes.nodes = withoutQuotes.nodes.map((n) =>
          n.objectApiName === 'Quote' || n.objectApiName === 'QuoteLineItem'
            ? { ...n, included: false }
            : n,
        );

        const summary = await new ForgeExecutor(orgDeps).execute(
          withoutQuotes,
          'src',
          'tgt',
          onProgress,
          { expandOrphanParents: true },
        );

        // Each on the opportunity the run wrote, which a quote may not go without.
        expect(inserted['Quote']).toEqual([
          { Name: 'First', OpportunityId: 'Opportunity:Deal' },
          { Name: 'Second', OpportunityId: 'Opportunity:Deal' },
        ]);
        expect(inserted['FeedItem']).toEqual([
          { Body: 'On the deal', ParentId: 'Opportunity:Deal' },
          { Body: 'On the first quote', ParentId: 'Quote:First' },
          { Body: 'On the second quote', ParentId: 'Quote:Second' },
        ]);
        // The objects of the graph are asked first, and the one found ends
        // the search: no account was ever described.
        expect(described).not.toContain('Account');
        expect(
          summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__'),
        ).toBeUndefined();
      });
    });

    describe('an id a lookup naming several objects holds', () => {
      const OPPORTUNITY = '006000000000001AAA';
      const QUOTE = '0Q0000000000001AAA';
      const PROCEDURE = '0mc000000000001AAA';
      /** The source org's key prefixes, as the describe the run holds of each object gives them. */
      const KEY_PREFIXES: Record<string, string> = {
        Opportunity: '006',
        Quote: '0Q0',
        EmailMessage: '02s',
        CalculationProcedure: '0mc',
        CalculationProcedureVersion: '0md',
      };
      /** What an email is related to: nearly any object, a calculation procedure among them. */
      const relatedTo: FieldInfo = {
        ...lookup('RelatedToId', 'Opportunity'),
        referenceTo: ['Opportunity', 'Quote', 'CalculationProcedure'],
      };
      const fields: Record<string, FieldInfo[]> = {
        Opportunity: [idField, text('Name')],
        Quote: [idField, text('Name'), lookup('OpportunityId', 'Opportunity')],
        EmailMessage: [idField, text('Subject'), relatedTo],
        CalculationProcedure: [idField, text('Name')],
        CalculationProcedureVersion: [
          idField,
          text('Name'),
          lookup('CalculationProcedureId', 'CalculationProcedure', true),
        ],
      };
      const tables = (): Record<string, FakeRow[]> => ({
        Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal' }],
        Quote: [{ Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY }],
        EmailMessage: [{ Id: '02s000000000001AAA', Subject: 'The offer', RelatedToId: QUOTE }],
        CalculationProcedure: [{ Id: PROCEDURE, Name: 'Discounts' }],
        CalculationProcedureVersion: [
          { Id: '0md000000000001AAA', Name: 'Discounts 1', CalculationProcedureId: PROCEDURE },
        ],
      });
      /** The graph discovery draws around the opportunity: each object the email names is its parent. */
      const graph = (): ForgeGraph =>
        makeGraph(
          [
            makeNode('Opportunity'),
            makeNode('Quote'),
            makeNode('EmailMessage'),
            makeNode('CalculationProcedure'),
            makeNode('CalculationProcedureVersion'),
          ],
          [
            edge('Opportunity', 'Quote'),
            edge('Opportunity', 'EmailMessage'),
            edge('Quote', 'EmailMessage'),
            edge('CalculationProcedure', 'EmailMessage'),
            { ...edge('CalculationProcedure', 'CalculationProcedureVersion'), required: true },
          ],
        );
      const scoped = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

      /** The fake orgs, which describe each object with its key prefix, and the statements sent. */
      function orgs() {
        const run = fakeOrgs(tables(), fields);
        run.orgDeps.describeObject = async (_org, object) => ({
          keyPrefix: KEY_PREFIXES[object] ?? null,
          recordTypes: [],
        });
        const sent: string[] = [];
        const query = run.orgDeps.queryRecords;
        run.orgDeps.queryRecords = async (org, soql, onTruncated) => {
          sent.push(soql);
          return query(org, soql, onTruncated);
        };
        return { ...run, sent };
      }
      const askedOfProcedures = (sent: string[]): string[] =>
        sent.filter((soql) => /FROM CalculationProcedure(Version)? /.test(soql));

      it('asks no object for an id its key prefix gives to another, in a dry run', async () => {
        // Run for real, the quote an email was related to was asked of every
        // object the email's lookup could name — a calculation procedure, a
        // document template, an expression set — and of their children: some
        // forty statements a run, each bound to come back empty.
        const { orgDeps, sent } = orgs();

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          {
            ...scoped,
            dryRun: true,
          },
        );

        expect(askedOfProcedures(sent)).toEqual([]);
        expect(progressEvents.map((e) => e.message)).toEqual(
          expect.arrayContaining([
            '[dry-run] EmailMessage: 1 record(s) would be inserted',
            'Skipped CalculationProcedure (out of scope: no parent in cache and not the root)',
          ]),
        );
        expect(summary.errors).toEqual([]);
      });

      it('writes the email against the quote it is related to, and nothing of the procedures', async () => {
        const { orgDeps, inserted, sent } = orgs();

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['EmailMessage']).toEqual([
          { Subject: 'The offer', RelatedToId: 'Quote:Offer' },
        ]);
        expect(inserted['CalculationProcedure']).toBeUndefined();
        expect(askedOfProcedures(sent)).toEqual([]);
        expect(summary.errors).toEqual([]);
      });

      it('tells the object of an id by the rows read of it when no describe gives its prefix', async () => {
        // A dry run keeps none of the rows it reads, and asked of the
        // describe alone, the prefixes of a source that gives none are unknown.
        const { orgDeps, sent } = orgs();
        delete orgDeps.describeObject;

        await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, {
          ...scoped,
          dryRun: true,
        });

        expect(askedOfProcedures(sent)).toEqual([]);
      });
    });

    describe('a feed item the platform writes itself', () => {
      const OPPORTUNITY = '006000000000001AAA';
      const POST = '0D5000000000001AAA';
      const CHANGE = '0D5000000000002AAA';
      const fields: Record<string, FieldInfo[]> = {
        Opportunity: [idField, text('Name')],
        FeedItem: [
          idField,
          text('Body'),
          text('Type'),
          {
            ...lookup('ParentId', 'Opportunity', true),
            referenceTo: ['Account', 'Opportunity'],
          },
        ],
        FeedComment: [idField, text('CommentBody'), lookup('FeedItemId', 'FeedItem', true)],
      };
      const tables = (): Record<string, FakeRow[]> => ({
        Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal' }],
        FeedItem: [
          { Id: POST, Body: 'Kick-off', Type: 'TextPost', ParentId: OPPORTUNITY },
          { Id: CHANGE, Body: null, Type: 'TrackedChange', ParentId: OPPORTUNITY },
        ],
        FeedComment: [
          { Id: '0D7000000000001AAA', CommentBody: 'On the post', FeedItemId: POST },
          { Id: '0D7000000000002AAA', CommentBody: 'On the change', FeedItemId: CHANGE },
        ],
      });
      const graph = (): ForgeGraph =>
        makeGraph(
          [makeNode('Opportunity'), makeNode('FeedItem'), makeNode('FeedComment')],
          [
            { ...edge('Opportunity', 'FeedItem'), type: 'master-detail', required: true },
            { ...edge('FeedItem', 'FeedComment'), type: 'master-detail', required: true },
          ],
        );
      const scoped = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

      /** The fake orgs of `tables`, whose target refuses a tracked change as the platform does. */
      function orgs(described: Record<string, FieldInfo[]> = fields, rows = tables()) {
        const run = fakeOrgs(rows, described);
        const insert = run.orgDeps.insertRecords;
        run.orgDeps.insertRecords = async (org, object, records) => {
          const results = await insert(org, object, records);
          return results.map((result, i) =>
            object === 'FeedItem' && records[i]['Type'] === 'TrackedChange'
              ? {
                  id: '',
                  success: false,
                  errors: [
                    'INVALID_FIELD: Cannot directly insert FeedItem with type TrackedChange',
                  ],
                }
              : result,
          );
        };
        return run;
      }

      const leftOut = {
        objectApiName: 'FeedItem',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'Type=TrackedChange (1 record)',
            messages: [
              'Not written: the platform writes each tracked change itself, and refuses one a copy sends.',
            ],
          },
        ],
      };

      it('leaves out a tracked change, which the platform refuses from a copy, and says so', async () => {
        // Run for real, the clone of an opportunity sent its one feed item, a
        // tracked change, and the platform refused it: "Cannot directly
        // insert FeedItem with type TrackedChange".
        const { orgDeps, inserted } = orgs();

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['FeedItem']).toEqual([
          { Body: 'Kick-off', Type: 'TextPost', ParentId: 'Opportunity:Deal' },
        ]);
        expect(summary.failedCount).toBe(0);
        expect(summary.errors).toEqual([leftOut]);
        expect(progressEvents.filter((e) => e.objectName === 'FeedItem').pop()).toMatchObject({
          status: 'done',
          message:
            'Completed FeedItem: 1 succeeded, 0 failed, 1 tracked change left out: the platform writes them itself',
        });
      });

      it.each([false, true])(
        'refuses a clone of a tracked change alone, a dry run (%s) too, which wrote nothing and ended without a failure',
        async (dryRun) => {
          const { orgDeps, inserted } = orgs();
          const alone = { rootRecordId: CHANGE, rootObjectApiName: 'FeedItem', dryRun };

          await expect(
            new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, alone),
          ).rejects.toMatchObject({
            stop: {
              code: 'NO_ROOTS',
              roots: { objectApiName: 'FeedItem', notCloned: 'platform' },
            },
          });
          expect(inserted).toEqual({});
        },
      );

      it('reads nothing that hangs from a tracked change it leaves out', async () => {
        // A comment cannot go in without the feed item it answers.
        const { orgDeps, inserted } = orgs();
        const read = recordReads(orgDeps);

        await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, scoped);

        expect([...(read['FeedComment'] ?? [])]).toEqual(['0D7000000000001AAA']);
        expect(inserted['FeedComment']).toEqual([
          { CommentBody: 'On the post', FeedItemId: 'FeedItem:1' },
        ]);
      });

      it('says in a dry run that a tracked change would be left out, and counts it among nothing inserted', async () => {
        const { orgDeps } = orgs();

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          { ...scoped, dryRun: true },
        );

        // Said as the read brings it, and again as the simulated write ends it.
        expect(progressEvents.map((e) => e.message)).toContain(
          '[dry-run] FeedItem: 1 record(s) would be inserted, 1 tracked change left out: the platform writes them itself',
        );
        expect(
          progressEvents.find((e) => e.objectName === 'FeedItem' && e.status === 'done')?.message,
        ).toBe(
          'Simulated FeedItem: 1 would be inserted, 0 failed, 1 tracked change left out: the platform writes them itself',
        );
        // The opportunity, the post and the comment on it.
        expect(summary.wouldInsertCount).toBe(3);
        expect(summary.errors).toEqual([leftOut]);
      });

      describe('a comment on one', () => {
        // As the org describes it: a comment's feed item may be a feed item or
        // the feed of any object, and the comment names the record the feed
        // item is on, which it cannot set.
        const described: Record<string, FieldInfo[]> = {
          ...fields,
          FeedComment: [
            idField,
            text('CommentBody'),
            {
              ...lookup('FeedItemId', 'FeedItem', true),
              referenceTo: ['FeedItem', 'OpportunityFeed'],
            },
            {
              ...lookup('ParentId', 'Opportunity'),
              referenceTo: ['Account', 'Opportunity'],
              createable: false,
            },
          ],
        };
        const withParents = (rows: Record<string, FakeRow[]>): Record<string, FakeRow[]> => ({
          ...rows,
          FeedComment: (rows['FeedComment'] ?? []).map((row) => ({
            ...row,
            ParentId: OPPORTUNITY,
          })),
        });
        const KEY_PREFIXES: Record<string, string> = {
          Opportunity: '006',
          FeedItem: '0D5',
          FeedComment: '0D7',
        };
        /** The graph discovery draws: a comment hangs from its feed item and from the record. */
        const describedGraph = (): ForgeGraph => {
          const drawn = graph();
          drawn.edges.push(edge('Opportunity', 'FeedComment'));
          return drawn;
        };

        /**
         * The fake orgs, read whole when a run reads whole tables, telling each
         * object's key prefix as a describe does.
         */
        function describedOrgs(rows = withParents(tables())) {
          const run = orgs(described, rows);
          run.orgDeps.queryRecords = async (_org, soql) => {
            const whole = /^SELECT .+ FROM (\w+)$/.exec(soql)?.[1];
            return whole ? (rows[whole] ?? []).map((row) => ({ ...row })) : selectRows(rows, soql);
          };
          run.orgDeps.describeObject = async (_org, object) => ({
            keyPrefix: KEY_PREFIXES[object] ?? null,
            recordTypes: [],
          });
          return run;
        }

        const commentLeftOut = {
          objectApiName: 'FeedComment',
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: 'FeedItemId → tracked change (1 record)',
              messages: [
                'Not written: FeedItemId may not be left empty, and the tracked change it names ' +
                  'is one the platform writes itself, which no copy sends.',
              ],
            },
          ],
        };

        it('leaves out a comment on a tracked change in a run that reads whole tables, and says so', async () => {
          // Read whole, the comments come with the rest, the one on the tracked
          // change among them: it names a feed item the run never writes, and
          // was held back as a failure for want of its parent.
          const { orgDeps, inserted } = describedOrgs();

          const summary = await new ForgeExecutor(orgDeps).execute(
            describedGraph(),
            'src',
            'tgt',
            onProgress,
          );

          expect(inserted['FeedComment']).toEqual([
            { CommentBody: 'On the post', FeedItemId: 'FeedItem:1' },
          ]);
          expect(summary.failedCount).toBe(0);
          expect(summary.errors).toEqual([leftOut, commentLeftOut]);
          expect(progressEvents.filter((e) => e.objectName === 'FeedComment').pop()).toMatchObject({
            status: 'done',
            message:
              'Completed FeedComment: 1 succeeded, 0 failed, 1 left out: FeedItemId names a ' +
              'tracked change, which the platform writes itself',
          });
        });

        it('says in a dry run of whole tables that a comment on a tracked change would be left out', async () => {
          const { orgDeps } = describedOrgs();

          const summary = await new ForgeExecutor(orgDeps).execute(
            describedGraph(),
            'src',
            'tgt',
            onProgress,
            { dryRun: true },
          );

          expect(progressEvents.map((e) => e.message)).toContain(
            '[dry-run] FeedComment: 1 record(s) would be inserted, 1 left out: FeedItemId names ' +
              'a tracked change, which the platform writes itself',
          );
          expect(
            progressEvents.find((e) => e.objectName === 'FeedComment' && e.status === 'done')
              ?.message,
          ).toBe(
            'Simulated FeedComment: 1 would be inserted, 0 failed, 1 left out: FeedItemId names ' +
              'a tracked change, which the platform writes itself',
          );
          expect(summary.errors).toEqual([leftOut, commentLeftOut]);
        });

        it('does not read a comment on a tracked change through the record while a post of it is in scope', async () => {
          // Read under the record, the comments are held to the feed items in
          // scope, which the tracked change never enters.
          const { orgDeps } = describedOrgs();
          const read = recordReads(orgDeps);

          await new ForgeExecutor(orgDeps).execute(
            describedGraph(),
            'src',
            'tgt',
            onProgress,
            scoped,
          );

          expect([...(read['FeedComment'] ?? [])]).toEqual(['0D7000000000001AAA']);
        });

        it('leaves out a comment on the one feed item of a record, a tracked change, reached through the record', async () => {
          // Scope reaches a comment through its feed item and through the
          // record. With no feed item in scope, nothing held the read to them:
          // the comment on the opportunity's tracked change was read under the
          // opportunity, and held back as a failure for want of its parent.
          const onTheChange = (row: FakeRow): boolean =>
            row['Type'] === 'TrackedChange' || row['FeedItemId'] === CHANGE;
          const rows = withParents({
            ...tables(),
            FeedItem: tables()['FeedItem'].filter(onTheChange),
            FeedComment: tables()['FeedComment'].filter(onTheChange),
          });
          const { orgDeps, inserted } = describedOrgs(rows);

          const summary = await new ForgeExecutor(orgDeps).execute(
            describedGraph(),
            'src',
            'tgt',
            onProgress,
            scoped,
          );

          expect(inserted['FeedComment'] ?? []).toEqual([]);
          expect(summary.failedCount).toBe(0);
          expect(summary.errors).toEqual([leftOut, commentLeftOut]);
        });

        it('sends no tracked change it finds as a missing parent, and leaves out the comment on it', async () => {
          // With the feed items left out of the graph, the comments' feed
          // items are parents the run copies on its way. Fetched by id, the
          // tracked change was sent like the post, and refused.
          const { orgDeps, inserted } = describedOrgs();
          const withoutFeedItems = describedGraph();
          withoutFeedItems.nodes = withoutFeedItems.nodes.map((n) =>
            n.objectApiName === 'FeedItem' ? { ...n, included: false } : n,
          );

          const summary = await new ForgeExecutor(orgDeps).execute(
            withoutFeedItems,
            'src',
            'tgt',
            onProgress,
            { expandOrphanParents: true },
          );

          expect(inserted['FeedItem']).toEqual([
            { Body: 'Kick-off', Type: 'TextPost', ParentId: 'Opportunity:Deal' },
          ]);
          expect(inserted['FeedComment']).toEqual([
            { CommentBody: 'On the post', FeedItemId: 'FeedItem:1' },
          ]);
          expect(summary.failedCount).toBe(0);
          expect(summary.errors).toEqual([leftOut, commentLeftOut]);
        });
      });
    });

    describe('an email, its task and their relations', () => {
      const OPPORTUNITY = '006000000000001AAA';
      const QUOTE = '0Q0000000000001AAA';
      const EMAIL = '02s000000000001AAA';
      const EMAIL_TASK = '00T000000000001AAA';
      /** What a task and an email are related to: nearly any object. */
      const what = (name: string, required = false): FieldInfo => ({
        ...lookup(name, 'Opportunity', required),
        referenceTo: ['Opportunity', 'Quote', 'Contact'],
      });
      const fields: Record<string, FieldInfo[]> = {
        Opportunity: [idField, text('Name')],
        Quote: [idField, text('Name'), lookup('OpportunityId', 'Opportunity')],
        Task: [idField, text('Subject'), text('TaskSubtype'), what('WhatId')],
        EmailMessage: [
          idField,
          text('Subject'),
          text('Status'),
          what('RelatedToId'),
          lookup('ActivityId', 'Task'),
        ],
        TaskRelation: [
          idField,
          lookup('TaskId', 'Task', true),
          what('RelationId', true),
          text('IsWhat'),
        ],
        EmailMessageRelation: [
          idField,
          lookup('EmailMessageId', 'EmailMessage', true),
          text('RelationType'),
          text('RelationAddress'),
        ],
      };
      /** The source as a real one held it: an email sent from a quote, with what the platform wrote of it. */
      const tables = (): Record<string, FakeRow[]> => ({
        Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal' }],
        Quote: [{ Id: QUOTE, Name: 'Offer', OpportunityId: OPPORTUNITY }],
        Task: [
          { Id: EMAIL_TASK, Subject: 'Email: The offer', TaskSubtype: 'Email', WhatId: QUOTE },
        ],
        EmailMessage: [
          {
            Id: EMAIL,
            Subject: 'The offer',
            Status: '3',
            RelatedToId: QUOTE,
            ActivityId: EMAIL_TASK,
          },
        ],
        TaskRelation: [
          { Id: '0RT000000000001AAA', TaskId: EMAIL_TASK, RelationId: QUOTE, IsWhat: true },
        ],
        EmailMessageRelation: [
          {
            Id: '0CZ000000000001AAA',
            EmailMessageId: EMAIL,
            RelationType: 'FromAddress',
            RelationAddress: 'sender@example.com',
          },
          {
            Id: '0CZ000000000002AAA',
            EmailMessageId: EMAIL,
            RelationType: 'ToAddress',
            RelationAddress: 'buyer@example.com',
          },
        ],
      });
      /** The graph discovery draws around the opportunity. */
      const graph = (): ForgeGraph =>
        makeGraph(
          [
            makeNode('Opportunity'),
            makeNode('Quote'),
            makeNode('Task'),
            makeNode('EmailMessage'),
            makeNode('TaskRelation'),
            makeNode('EmailMessageRelation'),
          ],
          [
            edge('Opportunity', 'Quote'),
            edge('Quote', 'Task'),
            edge('Quote', 'EmailMessage'),
            edge('Task', 'EmailMessage'),
            { ...edge('Task', 'TaskRelation'), required: true },
            edge('Quote', 'TaskRelation'),
            { ...edge('EmailMessage', 'EmailMessageRelation'), required: true },
          ],
        );
      const scoped = { rootRecordId: OPPORTUNITY, rootObjectApiName: 'Opportunity' };

      /**
       * The fake orgs, whose target answers as the platform does: it refuses
       * an email naming its task unless the email is on a case, and writes the
       * task of an email related to a record itself as it takes the email; it
       * refuses a task's relation to its what, which it writes with the task,
       * and an email's relation, which it writes from the email's addresses.
       *
       * @param platformWritesTasks - Whether the target writes an email's task.
       */
      function orgs(platformWritesTasks = true) {
        const run = fakeOrgs(tables(), fields);
        const target: Record<string, FakeRow[]> = { EmailMessage: [], Task: [], TaskRelation: [] };
        const order: string[] = [];
        const insert = run.orgDeps.insertRecords;
        run.orgDeps.insertRecords = async (org, object, records) => {
          if (records.length > 0) order.push(object);
          const refusal = (record: Record<string, unknown>): string | undefined => {
            if (object === 'EmailMessage' && record['ActivityId'] && !record['ParentId']) {
              return 'INSUFFICIENT_ACCESS_OR_READONLY: you cannot modify this field';
            }
            if (object === 'TaskRelation' && record['IsWhat'] !== true) {
              return 'FIELD_INTEGRITY_EXCEPTION: RelationId must be a contact or lead when isWhat is false.';
            }
            if (object === 'EmailMessageRelation') {
              return 'INVALID_OPERATION: operation not allowed';
            }
            return undefined;
          };
          const results = await insert(org, object, records);
          return results.map((result, i) => {
            const refused = refusal(records[i]);
            if (refused) return { id: '', success: false, errors: [refused] };
            if (object === 'EmailMessage') {
              const writesOne = platformWritesTasks && Boolean(records[i]['RelatedToId']);
              target['EmailMessage'].push({
                Id: result.id,
                ActivityId: writesOne ? '00TPLATFORM0001AAA' : null,
              });
              if (writesOne) {
                target['Task'].push({
                  Id: '00TPLATFORM0001AAA',
                  Subject: `Email: ${String(records[i]['Subject'])}`,
                  TaskSubtype: 'Email',
                  WhatId: String(records[i]['RelatedToId']),
                });
              }
            }
            return result;
          });
        };
        const query = run.orgDeps.queryRecords;
        run.orgDeps.queryRecords = async (org, soql, onTruncated) =>
          org === 'tgt' ? selectRows(target, soql) : query(org, soql, onTruncated);
        return { ...run, order };
      }

      it('sends the email without its task, before it, and links the task the platform wrote with it', async () => {
        // Run for real, the one email of an opportunity went with the task it
        // names and the target refused it: "you cannot modify this field".
        const { orgDeps, inserted, order } = orgs();

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['EmailMessage']).toEqual([
          { Subject: 'The offer', Status: '3', RelatedToId: 'Quote:Offer' },
        ]);
        expect(inserted['Task'] ?? []).toEqual([]);
        expect(order).toEqual(['Opportunity', 'Quote', 'EmailMessage']);
        expect(summary.remapTable[EMAIL_TASK]).toBe('00TPLATFORM0001AAA');
        // Written by the platform, and in what a removal deletes all the same.
        expect(summary.withTheirRecordSourceIds).toEqual([EMAIL_TASK]);
        expect(summary.existingSourceIds).not.toContain(EMAIL_TASK);
        expect(summary.createdByObject).toContainEqual({
          objectApiName: 'Task',
          sourceIds: [EMAIL_TASK],
        });
        expect([summary.successCount, summary.linkedCount]).toEqual([3, 1]);
        expect(summary.failedCount).toBe(0);
        expect(progressEvents.filter((e) => e.objectName === 'Task').pop()).toMatchObject({
          status: 'done',
          message:
            'Completed Task: 0 succeeded, 1 written by the platform with their email, 0 failed',
        });
      });

      it('lists the task the platform wrote with the email among no records the target held, in a run or a dry run', async () => {
        // Listed there, the results said "the target refused these records
        // because it already holds them" of a task that did not exist before
        // the run, and that nothing had sent.
        for (const dryRun of [false, true]) {
          const { orgDeps } = orgs();

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph(),
            'src',
            'tgt',
            onProgress,
            { ...scoped, dryRun },
          );

          expect(summary.linkedCount, `dryRun ${String(dryRun)}`).toBe(1);
          expect(summary.existingRecords, `dryRun ${String(dryRun)}`).toEqual([]);
          expect(summary.writtenByThePlatform, `dryRun ${String(dryRun)}`).toEqual([
            { objectApiName: 'Task', rows: 1 },
          ]);
        }
      });

      it('counts at its gate the task the platform writes with an email the run creates, which the run may yet send, in a run or a dry run', async () => {
        for (const dryRun of [false, true]) {
          const { orgDeps, inserted } = orgs();
          let shown: ForgeWriteBoundary | undefined;

          await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, {
            ...scoped,
            dryRun,
            beforeWrite: async (boundary) => {
              shown = boundary;
            },
          });

          const plan = writePlanOf(shown?.objects ?? []);
          expect(plan.objects.find((o) => o.objectApiName === 'Task')?.rows).toBe(1);
          expect(plan.leftOut?.byThePlatform).toBeUndefined();
          // Linked to the platform's, as ever, once the email is in.
          if (!dryRun) expect(inserted['Task'] ?? []).toEqual([]);
        }
      });

      it('counts at its gate the task of an email whose record the target then refuses, which the run sends itself', async () => {
        // The quote refused, the email goes in related to nothing and the
        // platform writes it no task: the run sends the task, which its gate
        // had left out of the records --max-total holds it to.
        const { orgDeps, inserted } = orgs();
        const insert = orgDeps.insertRecords;
        orgDeps.insertRecords = async (org, object, records) =>
          object === 'Quote'
            ? records.map(() => ({
                id: '',
                success: false,
                errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Quotes are closed'],
              }))
            : insert(org, object, records);
        let shown: ForgeWriteBoundary | undefined;

        await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress, {
          ...scoped,
          beforeWrite: async (boundary) => {
            shown = boundary;
          },
        });

        const plan = writePlanOf(shown?.objects ?? []);
        const sent = Object.entries(inserted)
          .filter(([object]) => object !== 'Quote')
          .reduce((sum, [, rows]) => sum + rows.length, 0);
        expect(inserted['Task']).toHaveLength(1);
        expect(plan.totalRows).toBeGreaterThanOrEqual(sent);
        expect(plan.objects.find((o) => o.objectApiName === 'Task')?.rows).toBe(1);
      });

      it('writes the task itself, after the email, when the platform wrote none with it', async () => {
        // Each email a clone wrote into a sandbox whose quote it could not
        // write went in related to nothing, and the target gave it no task.
        const { orgDeps, inserted, order } = orgs(false);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['EmailMessage']).toEqual([
          { Subject: 'The offer', Status: '3', RelatedToId: 'Quote:Offer' },
        ]);
        expect(inserted['Task']).toEqual([
          { Subject: 'Email: The offer', TaskSubtype: 'Email', WhatId: 'Quote:Offer' },
        ]);
        expect(order).toEqual(['Opportunity', 'Quote', 'EmailMessage', 'Task']);
        expect(summary.existingSourceIds).not.toContain(EMAIL_TASK);
        expect(summary.withTheirRecordSourceIds).toBeUndefined();
        expect(summary.failedCount).toBe(0);
      });

      it("leaves the task's relation to its what and the email's relations to the platform, and says why", async () => {
        const { orgDeps, inserted } = orgs();

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['TaskRelation'] ?? []).toEqual([]);
        expect(inserted['EmailMessageRelation'] ?? []).toEqual([]);
        expect(summary.failedCount).toBe(0);
        expect(summary.errors).toEqual([
          {
            objectApiName: 'TaskRelation',
            stage: 'scope',
            failedCount: 0,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: 'IsWhat=true (1 record)',
                messages: [
                  "Not written: the platform writes each what relation itself, from the task's WhatId.",
                ],
              },
            ],
          },
          {
            objectApiName: 'EmailMessageRelation',
            stage: 'scope',
            failedCount: 0,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: 'RelationId empty (2 records)',
                messages: [
                  "Not written: the platform writes each email relation itself, from the email's addresses.",
                ],
              },
            ],
          },
        ]);
        expect(
          progressEvents.filter((e) => e.objectName === 'EmailMessageRelation').pop()?.message,
        ).toBe(
          "Completed EmailMessageRelation: 0 succeeded, 0 failed, 2 email relations left out: the platform writes them itself, from the email's addresses",
        );
      });

      it('keeps the task first and its id on an email on a case, which may name it', async () => {
        const CASE = '500000000000001AAA';
        const caseFields: Record<string, FieldInfo[]> = {
          Case: [idField, text('Subject')],
          Task: [idField, text('Subject'), { ...what('WhatId'), referenceTo: ['Case'] }],
          EmailMessage: [
            idField,
            text('Subject'),
            lookup('ParentId', 'Case'),
            lookup('ActivityId', 'Task'),
          ],
        };
        const run = fakeOrgs(
          {
            Case: [{ Id: CASE, Subject: 'Broken' }],
            Task: [{ Id: EMAIL_TASK, Subject: 'Unread email', WhatId: CASE }],
            EmailMessage: [
              { Id: EMAIL, Subject: 'It is broken', ParentId: CASE, ActivityId: EMAIL_TASK },
            ],
          },
          caseFields,
        );
        const caseGraph = makeGraph(
          [makeNode('Case'), makeNode('Task'), makeNode('EmailMessage')],
          [edge('Case', 'Task'), edge('Case', 'EmailMessage'), edge('Task', 'EmailMessage')],
        );

        const summary = await new ForgeExecutor(run.orgDeps).execute(
          caseGraph,
          'src',
          'tgt',
          onProgress,
          { rootRecordId: CASE, rootObjectApiName: 'Case' },
        );

        expect(Object.keys(run.inserted)).toEqual(['Case', 'Task', 'EmailMessage']);
        expect(run.inserted['EmailMessage']).toEqual([
          { Subject: 'It is broken', ParentId: 'Case:Broken', ActivityId: 'Task:Unread email' },
        ]);
        expect(summary.errors).toEqual([]);
      });

      describe('emails on a case and others in one run', () => {
        const ACCOUNT = '001000000000001AAA';
        const CASE = '500000000000001AAA';
        const OFFER = '02s000000000011AAA';
        const OFFER_TASK = '00T000000000011AAA';
        const ON_THE_CASE = '02s000000000012AAA';
        const ON_THE_CASE_TASK = '00T000000000012AAA';
        const RELATED_TO_THE_CASE = '02s000000000013AAA';
        const RELATED_TO_THE_CASE_TASK = '00T000000000013AAA';
        const PLATFORM_TASK = '00TPLATFORM0002AAA';
        /** What an email or a task of an account and its case is related to. */
        const toAccountOrCase = (name: string): FieldInfo => ({
          ...lookup(name, 'Account'),
          referenceTo: ['Account', 'Case'],
        });

        /**
         * An account with an offer emailed from it, and a case with one email
         * on it and another related to it alone: each email names its task.
         */
        const mixedTables = (): Record<string, FakeRow[]> => ({
          Account: [{ Id: ACCOUNT, Name: 'Acme' }],
          Case: [{ Id: CASE, Subject: 'Broken', AccountId: ACCOUNT }],
          Task: [
            { Id: OFFER_TASK, Subject: 'Email: Offer', WhatId: ACCOUNT },
            { Id: ON_THE_CASE_TASK, Subject: 'Unread email', WhatId: CASE },
            { Id: RELATED_TO_THE_CASE_TASK, Subject: 'Second email', WhatId: CASE },
          ],
          EmailMessage: [
            { Id: OFFER, Subject: 'Offer', RelatedToId: ACCOUNT, ActivityId: OFFER_TASK },
            {
              Id: ON_THE_CASE,
              Subject: 'It is broken',
              ParentId: CASE,
              ActivityId: ON_THE_CASE_TASK,
            },
            {
              Id: RELATED_TO_THE_CASE,
              Subject: 'Still broken',
              RelatedToId: CASE,
              ActivityId: RELATED_TO_THE_CASE_TASK,
            },
          ],
        });
        const mixedFields: Record<string, FieldInfo[]> = {
          Account: [idField, text('Name')],
          Case: [idField, text('Subject'), lookup('AccountId', 'Account')],
          Task: [idField, text('Subject'), toAccountOrCase('WhatId')],
          EmailMessage: [
            idField,
            text('Subject'),
            lookup('ParentId', 'Case'),
            toAccountOrCase('RelatedToId'),
            lookup('ActivityId', 'Task'),
          ],
        };

        /**
         * A run of `tables`, by default the account and its case above. The
         * target answers as the platform does: it takes an email's task only
         * when the email is on a case — its ParentId, or a case in its
         * RelatedToId — and writes the task of every other email related to a
         * record itself.
         */
        function mixedRun(tables = mixedTables(), fields = mixedFields) {
          const run = fakeOrgs(tables, fields);
          const target: Record<string, FakeRow[]> = { EmailMessage: [], Task: [] };
          const order: string[] = [];
          const insert = run.orgDeps.insertRecords;
          run.orgDeps.insertRecords = async (org, object, records) => {
            if (records.length > 0) order.push(object);
            // A case's id begins with 500 in the target as in every org.
            if (object === 'Case') {
              (run.inserted['Case'] ??= []).push(...records);
              return records.map(() => ({ id: '500NEW000000001AAA', success: true, errors: [] }));
            }
            const results = await insert(org, object, records);
            return results.map((result, i) => {
              const record = records[i];
              if (object !== 'EmailMessage') return result;
              const onACase =
                Boolean(record['ParentId']) || String(record['RelatedToId']).startsWith('500');
              if (record['ActivityId'] && !onACase) {
                return {
                  id: '',
                  success: false,
                  errors: ['INSUFFICIENT_ACCESS_OR_READONLY: you cannot modify this field'],
                };
              }
              if (!record['ActivityId'] && record['RelatedToId']) {
                target['Task'].push({
                  Id: PLATFORM_TASK,
                  Subject: `Email: ${String(record['Subject'])}`,
                  WhatId: String(record['RelatedToId']),
                });
              }
              target['EmailMessage'].push({
                Id: result.id,
                ActivityId: record['ActivityId']
                  ? String(record['ActivityId'])
                  : record['RelatedToId']
                    ? PLATFORM_TASK
                    : null,
              });
              return result;
            });
          };
          const query = run.orgDeps.queryRecords;
          run.orgDeps.queryRecords = async (org, soql, onTruncated) =>
            org === 'tgt' ? selectRows(target, soql) : query(org, soql, onTruncated);
          const graph = makeGraph(
            [makeNode('Account'), makeNode('Case'), makeNode('Task'), makeNode('EmailMessage')],
            [
              edge('Account', 'Case'),
              edge('Account', 'Task'),
              edge('Case', 'Task'),
              edge('Account', 'EmailMessage'),
              edge('Case', 'EmailMessage'),
              edge('Task', 'EmailMessage'),
            ],
          );
          return { ...run, order, graph };
        }

        it('writes an email on a case after the task it names, with it, and the others before theirs', async () => {
          // A run that held an email on a case wrote every task first, and
          // the offer's email then went in with a task of its own from the
          // platform, beside the one read from the source: two for one email.
          const { orgDeps, inserted, order, graph } = mixedRun();

          const summary = await new ForgeExecutor(orgDeps).execute(
            graph,
            'src',
            'tgt',
            onProgress,
            { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' },
          );

          expect(order).toEqual(['Account', 'Case', 'EmailMessage', 'Task', 'EmailMessage']);
          expect(inserted['Task']).toEqual([
            { Subject: 'Unread email', WhatId: '500NEW000000001AAA' },
            { Subject: 'Second email', WhatId: '500NEW000000001AAA' },
          ]);
          expect(inserted['EmailMessage']).toEqual([
            { Subject: 'Offer', RelatedToId: 'Account:Acme' },
            {
              Subject: 'It is broken',
              ParentId: '500NEW000000001AAA',
              ActivityId: 'Task:Unread email',
            },
            {
              Subject: 'Still broken',
              RelatedToId: '500NEW000000001AAA',
              ActivityId: 'Task:Second email',
            },
          ]);
          expect(summary.remapTable[OFFER_TASK]).toBe(PLATFORM_TASK);
          expect(summary.withTheirRecordSourceIds).toContain(OFFER_TASK);
          expect(summary.failedCount).toBe(0);
          expect(summary.errors).toEqual([]);
          // One line ends the object, with what each of its two writes came
          // to: two read as two objects, the second with the emails that had
          // waited alone.
          const emailEnds = progressEvents.filter(
            (e) => e.objectName === 'EmailMessage' && (e.status === 'done' || e.status === 'error'),
          );
          expect(emailEnds.map((e) => e.message)).toEqual([
            'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; after their task: 2 succeeded, 0 failed',
          ]);
          expect(emailEnds[0].status).toBe('done');
        });

        it('ends the email object in one line as a failure when its first write failed, with the emails that waited', async () => {
          const { orgDeps, graph } = mixedRun();
          const insert = orgDeps.insertRecords;
          orgDeps.insertRecords = async (org, object, records) =>
            object === 'EmailMessage' && records.some((r) => r['Subject'] === 'Offer')
              ? records.map(() => ({
                  id: '',
                  success: false,
                  errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no offer by email'],
                }))
              : insert(org, object, records);

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
            rootRecordId: ACCOUNT,
            rootObjectApiName: 'Account',
          });

          const emailEnds = progressEvents.filter(
            (e) => e.objectName === 'EmailMessage' && (e.status === 'done' || e.status === 'error'),
          );
          expect(emailEnds.map((e) => [e.status, e.message])).toEqual([
            [
              'error',
              'Failed all EmailMessage records: 1 failed; after their task: 2 succeeded, 0 failed',
            ],
          ]);
        });

        it('ends the email object in one line, stopped, when a cancel stops the emails that waited for their task', async () => {
          // The cancel comes as the write of the emails that waited begins:
          // they are never sent, and the object ends on one line with what
          // its first write came to.
          const { orgDeps, graph } = mixedRun();
          const executor = new ForgeExecutor(orgDeps);
          let emailWrites = 0;
          orgDeps.describeObject = async (org, object) => {
            if (org === 'tgt' && object === 'EmailMessage' && ++emailWrites === 2) {
              executor.abort();
            }
            return { keyPrefix: null, recordTypes: [] };
          };

          const error = await executor
            .execute(graph, 'src', 'tgt', onProgress, {
              rootRecordId: ACCOUNT,
              rootObjectApiName: 'Account',
            })
            .catch((err: unknown) => err);

          expect(error).toBeInstanceOf(ForgeAbortedError);
          const emailEnds = progressEvents.filter(
            (e) =>
              e.objectName === 'EmailMessage' &&
              (e.status === 'done' || e.status === 'error' || e.status === 'stopped'),
          );
          expect(emailEnds.map((e) => [e.status, e.message])).toEqual([
            [
              'stopped',
              'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; ' +
                'stopped after their task: 0 succeeded, 0 failed, 2 not sent',
            ],
          ]);
          // The tallies the audit trail records the run from count them as the
          // line does.
          expect(partialSummaryOf(error)?.notSentByObject).toEqual([
            { objectApiName: 'EmailMessage', notSent: 2 },
          ]);
        });

        it('still writes the emails that waited for their task when the target refuses the tasks', async () => {
          // The tasks' write failed as a whole: the emails on the case go in
          // all the same, at the end of the run, rather than being dropped.
          const { orgDeps, inserted, graph } = mixedRun();
          const insert = orgDeps.insertRecords;
          orgDeps.insertRecords = async (org, object, records) =>
            object === 'Task'
              ? records.map(() => ({ id: '', success: false, errors: ['UNKNOWN_EXCEPTION'] }))
              : insert(org, object, records);

          await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, {
            rootRecordId: ACCOUNT,
            rootObjectApiName: 'Account',
          });

          expect((inserted['EmailMessage'] ?? []).map((e) => e['Subject'])).toEqual([
            'Offer',
            'It is broken',
            'Still broken',
          ]);
        });

        it('holds the emails on a case back in a run of whole tables too, until the tasks are read and written', async () => {
          // A run of whole tables reads each node at its turn: the tasks are
          // not read yet when the emails are written.
          const { orgDeps, inserted, order, graph } = mixedRun();
          const tables: Record<string, FakeRow[]> = {
            Account: [{ Id: ACCOUNT, Name: 'Acme' }],
            Case: [{ Id: CASE, Subject: 'Broken', AccountId: ACCOUNT }],
            Task: [
              { Id: OFFER_TASK, Subject: 'Email: Offer', WhatId: ACCOUNT },
              { Id: ON_THE_CASE_TASK, Subject: 'Unread email', WhatId: CASE },
            ],
            EmailMessage: [
              { Id: OFFER, Subject: 'Offer', RelatedToId: ACCOUNT, ActivityId: OFFER_TASK },
              {
                Id: ON_THE_CASE,
                Subject: 'It is broken',
                ParentId: CASE,
                ActivityId: ON_THE_CASE_TASK,
              },
            ],
          };
          const query = orgDeps.queryRecords;
          orgDeps.queryRecords = async (org, soql, onTruncated) =>
            org === 'src'
              ? (tables[/\bFROM (\w+)/.exec(soql)?.[1] ?? ''] ?? []).map((row) => ({ ...row }))
              : query(org, soql, onTruncated);

          const summary = await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress);

          expect(order).toEqual(['Account', 'Case', 'EmailMessage', 'Task', 'EmailMessage']);
          expect(inserted['Task']).toEqual([
            { Subject: 'Unread email', WhatId: '500NEW000000001AAA' },
          ]);
          expect(inserted['EmailMessage']).toEqual([
            { Subject: 'Offer', RelatedToId: 'Account:Acme' },
            {
              Subject: 'It is broken',
              ParentId: '500NEW000000001AAA',
              ActivityId: 'Task:Unread email',
            },
          ]);
          expect(summary.remapTable[OFFER_TASK]).toBe(PLATFORM_TASK);
          expect(summary.failedCount).toBe(0);
        });

        /** How the email object ended, as each of its ends was said. */
        const emailEnds = (): Array<[string, string | undefined]> =>
          progressEvents
            .filter(
              (e) =>
                e.objectName === 'EmailMessage' &&
                (e.status === 'done' || e.status === 'error' || e.status === 'stopped'),
            )
            .map((e) => [e.status, e.message]);

        it('ends the email object stopped, with the emails that waited never sent, when a cancel stops the run before the tasks', async () => {
          // The end of the first write is a step on the way, kept for the
          // write of the emails that wait for their task. The run stopped
          // before the task node's turn: the object ended on its first
          // write's line, done, and the graph drew it finished with two of
          // its emails never sent.
          const { orgDeps, inserted, graph } = mixedRun();
          const executor = new ForgeExecutor(orgDeps);
          const insert = orgDeps.insertRecords;
          orgDeps.insertRecords = async (org, object, records) => {
            if (object === 'EmailMessage') executor.abort();
            return insert(org, object, records);
          };

          const error = await executor
            .execute(graph, 'src', 'tgt', onProgress, {
              rootRecordId: ACCOUNT,
              rootObjectApiName: 'Account',
            })
            .catch((err: unknown) => err);

          expect(error).toBeInstanceOf(ForgeAbortedError);
          expect(inserted['Task'] ?? []).toEqual([]);
          expect(emailEnds()).toEqual([
            [
              'stopped',
              'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; ' +
                'stopped: 2 not sent',
            ],
          ]);
          // The audit trail counts them as the line does.
          expect(partialSummaryOf(error)?.notSentByObject).toEqual([
            { objectApiName: 'EmailMessage', notSent: 2 },
          ]);
        });

        it('ends the email object stopped when a cancel comes as the tasks are written, before the emails that waited', async () => {
          // The cancel comes during the tasks' last call: the tasks go in,
          // and the emails that waited for them are not sent.
          const { orgDeps, inserted, graph } = mixedRun();
          const executor = new ForgeExecutor(orgDeps);
          const insert = orgDeps.insertRecords;
          orgDeps.insertRecords = async (org, object, records) => {
            if (object === 'Task') executor.abort();
            return insert(org, object, records);
          };

          const error = await executor
            .execute(graph, 'src', 'tgt', onProgress, {
              rootRecordId: ACCOUNT,
              rootObjectApiName: 'Account',
            })
            .catch((err: unknown) => err);

          expect(error).toBeInstanceOf(ForgeAbortedError);
          expect((inserted['Task'] ?? []).map((t) => t['Subject'])).toEqual([
            'Unread email',
            'Second email',
          ]);
          expect((inserted['EmailMessage'] ?? []).map((e) => e['Subject'])).toEqual(['Offer']);
          expect(emailEnds()).toEqual([
            [
              'stopped',
              'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; ' +
                'stopped: 2 not sent',
            ],
          ]);
          expect(partialSummaryOf(error)?.notSentByObject).toEqual([
            { objectApiName: 'EmailMessage', notSent: 2 },
          ]);
        });

        it('keeps the email object a failure when its first write failed and a cancel stops the run before the tasks', async () => {
          const { orgDeps, graph } = mixedRun();
          const executor = new ForgeExecutor(orgDeps);
          const insert = orgDeps.insertRecords;
          orgDeps.insertRecords = async (org, object, records) => {
            if (object !== 'EmailMessage') return insert(org, object, records);
            executor.abort();
            return records.map(() => ({
              id: '',
              success: false,
              errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no offer by email'],
            }));
          };

          const error = await executor
            .execute(graph, 'src', 'tgt', onProgress, {
              rootRecordId: ACCOUNT,
              rootObjectApiName: 'Account',
            })
            .catch((err: unknown) => err);

          expect(emailEnds()).toEqual([
            ['error', 'Failed all EmailMessage records: 1 failed; stopped: 2 not sent'],
          ]);
          // The offer the target refused counts as failed; the emails that
          // waited, as not sent.
          expect(partialSummaryOf(error)).toMatchObject({
            failedCount: 1,
            notSentByObject: [{ objectApiName: 'EmailMessage', notSent: 2 }],
          });
        });

        it('keeps the email object done when a failure, not a cancel, ends the run before the tasks, and says what it never sent', async () => {
          // Not a cancel: the run fails as the tasks are written — here, on
          // the listener its progress goes to.
          const { orgDeps, graph } = mixedRun();
          let emailsWaiting = false;
          const failing = (event: ForgeProgressEvent): void => {
            onProgress(event);
            if (event.objectName === 'EmailMessage' && event.status === 'running') {
              emailsWaiting ||= event.message?.startsWith('Completed EmailMessage') === true;
            }
            if (emailsWaiting && event.objectName === 'Task') throw new Error('listener gone');
          };

          const error = await new ForgeExecutor(orgDeps)
            .execute(graph, 'src', 'tgt', failing, {
              rootRecordId: ACCOUNT,
              rootObjectApiName: 'Account',
            })
            .catch((err: unknown) => err);

          expect(error).toBeInstanceOf(Error);
          expect(error).not.toBeInstanceOf(ForgeAbortedError);
          expect(emailEnds()).toEqual([
            [
              'done',
              'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; ' +
                '2 not sent',
            ],
          ]);
          // Kept from the target by the failure as by a cancel: counted as the
          // line says them.
          expect(partialSummaryOf(error)?.notSentByObject).toEqual([
            { objectApiName: 'EmailMessage', notSent: 2 },
          ]);
        });

        it('counts the emails that waited for their task among those not sent when a cancel stops the first write', async () => {
          // The cancel comes as the first write is made ready, before its
          // call: the offer is not sent, and the run stops before the tasks'
          // turn, so the emails on the case never are either. The line counted
          // the offer alone as not sent, and named the others as still waiting.
          const { orgDeps, inserted, graph } = mixedRun();
          const executor = new ForgeExecutor(orgDeps);
          orgDeps.describeObject = async (org, object) => {
            if (org === 'tgt' && object === 'EmailMessage') executor.abort();
            return { keyPrefix: null, recordTypes: [] };
          };

          const error = await executor
            .execute(graph, 'src', 'tgt', onProgress, {
              rootRecordId: ACCOUNT,
              rootObjectApiName: 'Account',
            })
            .catch((err: unknown) => err);

          expect(error).toBeInstanceOf(ForgeAbortedError);
          expect(inserted['EmailMessage'] ?? []).toEqual([]);
          expect(inserted['Task'] ?? []).toEqual([]);
          expect(emailEnds()).toEqual([
            [
              'stopped',
              'Stopped EmailMessage: 0 succeeded, 0 failed, ' +
                '3 not sent (2 on a case waiting for their tasks)',
            ],
          ]);
          // Counted once, as the line says them: the emails that waited are
          // among the three.
          expect(partialSummaryOf(error)?.notSentByObject).toEqual([
            { objectApiName: 'EmailMessage', notSent: 3 },
          ]);
        });

        /** The account and its case without the offer: every email is on the case, and waits for its task. */
        const onTheCaseAlone = (): Record<string, FakeRow[]> => {
          const tables = mixedTables();
          return {
            ...tables,
            Task: tables['Task'].filter((task) => task['Id'] !== OFFER_TASK),
            EmailMessage: tables['EmailMessage'].filter((email) => email['Id'] !== OFFER),
          };
        };
        const fromTheAccount = { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' };

        describe('every email waiting for its task', () => {
          it('writes the emails once their tasks are in, and ends the email object on that write', async () => {
            const { orgDeps, inserted, order, graph } = mixedRun(onTheCaseAlone());

            const summary = await new ForgeExecutor(orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              fromTheAccount,
            );

            expect(order).toEqual(['Account', 'Case', 'Task', 'EmailMessage']);
            expect((inserted['EmailMessage'] ?? []).map((e) => e['Subject'])).toEqual([
              'It is broken',
              'Still broken',
            ]);
            expect(summary.failedCount).toBe(0);
            expect(emailEnds()).toEqual([
              ['done', 'Completed EmailMessage after their task: 2 succeeded, 0 failed'],
            ]);
          });

          it('ends the email object stopped, with its emails never sent, when a cancel stops the run before the tasks', async () => {
            // The object's turn writes nothing, and says its emails wait as a
            // step on the way. The cancel came as the object was made ready,
            // and the run stopped before the tasks' turn: the object's last
            // word was that its emails were waiting, the graph drew it running
            // in a run that had stopped, and no line said what it never sent.
            const { orgDeps, inserted, graph } = mixedRun(onTheCaseAlone());
            const executor = new ForgeExecutor(orgDeps);
            orgDeps.describeObject = async (org, object) => {
              if (org === 'tgt' && object === 'EmailMessage') executor.abort();
              return { keyPrefix: null, recordTypes: [] };
            };

            const error = await executor
              .execute(graph, 'src', 'tgt', onProgress, fromTheAccount)
              .catch((err: unknown) => err);

            expect(error).toBeInstanceOf(ForgeAbortedError);
            expect(inserted['EmailMessage'] ?? []).toEqual([]);
            expect(inserted['Task'] ?? []).toEqual([]);
            expect(emailEnds()).toEqual([
              ['stopped', 'EmailMessage: 2 on a case waiting for their tasks; stopped: 2 not sent'],
            ]);
            expect(partialSummaryOf(error)?.notSentByObject).toEqual([
              { objectApiName: 'EmailMessage', notSent: 2 },
            ]);
          });

          it('ends the email object stopped when a cancel comes as the tasks are written, before its emails', async () => {
            const { orgDeps, inserted, graph } = mixedRun(onTheCaseAlone());
            const executor = new ForgeExecutor(orgDeps);
            const insert = orgDeps.insertRecords;
            orgDeps.insertRecords = async (org, object, records) => {
              if (object === 'Task') executor.abort();
              return insert(org, object, records);
            };

            const error = await executor
              .execute(graph, 'src', 'tgt', onProgress, fromTheAccount)
              .catch((err: unknown) => err);

            expect(error).toBeInstanceOf(ForgeAbortedError);
            expect((inserted['Task'] ?? []).map((t) => t['Subject'])).toEqual([
              'Unread email',
              'Second email',
            ]);
            expect(inserted['EmailMessage'] ?? []).toEqual([]);
            expect(emailEnds()).toEqual([
              ['stopped', 'EmailMessage: 2 on a case waiting for their tasks; stopped: 2 not sent'],
            ]);
            expect(partialSummaryOf(error)?.notSentByObject).toEqual([
              { objectApiName: 'EmailMessage', notSent: 2 },
            ]);
          });

          it('ends the email object in the words of a failure when one that is not a cancel ends the run before the tasks', async () => {
            const { orgDeps, graph } = mixedRun(onTheCaseAlone());
            let emailsWaiting = false;
            const failing = (event: ForgeProgressEvent): void => {
              onProgress(event);
              if (event.objectName === 'EmailMessage' && event.status === 'running') {
                emailsWaiting ||= event.message?.includes('waiting for their tasks') === true;
              }
              if (emailsWaiting && event.objectName === 'Task') throw new Error('listener gone');
            };

            const error = await new ForgeExecutor(orgDeps)
              .execute(graph, 'src', 'tgt', failing, fromTheAccount)
              .catch((err: unknown) => err);

            expect(error).toBeInstanceOf(Error);
            expect(error).not.toBeInstanceOf(ForgeAbortedError);
            expect(emailEnds()).toEqual([
              ['done', 'EmailMessage: 2 on a case waiting for their tasks; 2 not sent'],
            ]);
            expect(partialSummaryOf(error)?.notSentByObject).toEqual([
              { objectApiName: 'EmailMessage', notSent: 2 },
            ]);
          });
        });

        describe('an email held back for an object the run excludes', () => {
          const REGIONAL_OFFER = '02s000000000014AAA';
          /**
           * A run of `tables` with one more email of the account's, which
           * names a region in a lookup it may not leave empty: an object the
           * run excludes. The email is held back as it is read, and the email
           * object's last line says so.
           */
          const withARegionalOffer = (tables: Record<string, FakeRow[]>) =>
            mixedRun(
              {
                ...tables,
                EmailMessage: [
                  ...tables['EmailMessage'],
                  {
                    Id: REGIONAL_OFFER,
                    Subject: 'Regional offer',
                    RelatedToId: ACCOUNT,
                    Region__c: 'a0R000000000001AAA',
                  },
                ],
              },
              {
                ...mixedFields,
                EmailMessage: [
                  ...mixedFields['EmailMessage'],
                  lookup('Region__c', 'Region__c', true),
                ],
              },
            );
          const regionsExcluded = { ...fromTheAccount, excludedObjects: ['Region__c'] };
          // Counted with the failures, as the run counts it: said as not
          // written beside "0 failed", the line read as if it had not failed.
          const why = 'held back for want of Region__c, excluded from this run';
          /** Said after the failures of a write that counts it with them. */
          const ofThem = `, 1 of them ${why}`;
          /** Said on a line that counts no failure of it. */
          const failedOnItsOwn = `, 1 failed, ${why}`;

          it('says it once, on the line of the emails that waited for their task', async () => {
            const { orgDeps, graph } = withARegionalOffer(mixedTables());

            await new ForgeExecutor(orgDeps).execute(
              graph,
              'src',
              'tgt',
              onProgress,
              regionsExcluded,
            );

            expect(emailEnds()).toEqual([
              [
                'done',
                'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; ' +
                  `after their task: 2 succeeded, 1 failed${ofThem}`,
              ],
            ]);
          });

          it('says it on the line a cancel that stops the first write ends the object with', async () => {
            // Said on the line of the emails that waited, a later one: the
            // cancel stopped the run before it, and the object's last line
            // left the email out, which only the run's errors still named.
            const { orgDeps, graph } = withARegionalOffer(mixedTables());
            const executor = new ForgeExecutor(orgDeps);
            orgDeps.describeObject = async (org, object) => {
              if (org === 'tgt' && object === 'EmailMessage') executor.abort();
              return { keyPrefix: null, recordTypes: [] };
            };

            const error = await executor
              .execute(graph, 'src', 'tgt', onProgress, regionsExcluded)
              .catch((err: unknown) => err);

            expect(error).toBeInstanceOf(ForgeAbortedError);
            expect(partialSummaryOf(error)?.errors).toContainEqual(
              expect.objectContaining({ objectApiName: 'EmailMessage', failedCount: 1 }),
            );
            expect(emailEnds()).toEqual([
              [
                'stopped',
                `Stopped EmailMessage: 0 succeeded, 1 failed${ofThem}, ` +
                  '3 not sent (2 on a case waiting for their tasks)',
              ],
            ]);
          });

          it('says it on the line of the first write when a cancel stops the run before the tasks', async () => {
            const { orgDeps, graph } = withARegionalOffer(mixedTables());
            const executor = new ForgeExecutor(orgDeps);
            const insert = orgDeps.insertRecords;
            orgDeps.insertRecords = async (org, object, records) => {
              if (object === 'EmailMessage') executor.abort();
              return insert(org, object, records);
            };

            const error = await executor
              .execute(graph, 'src', 'tgt', onProgress, regionsExcluded)
              .catch((err: unknown) => err);

            expect(error).toBeInstanceOf(ForgeAbortedError);
            expect(emailEnds()).toEqual([
              [
                'stopped',
                'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; ' +
                  `stopped: 2 not sent${failedOnItsOwn}`,
              ],
            ]);
          });

          it('says it on the line of an object whose other emails all waited, when a cancel stops the run before the tasks', async () => {
            const { orgDeps, graph } = withARegionalOffer(onTheCaseAlone());
            const executor = new ForgeExecutor(orgDeps);
            orgDeps.describeObject = async (org, object) => {
              if (org === 'tgt' && object === 'EmailMessage') executor.abort();
              return { keyPrefix: null, recordTypes: [] };
            };

            const error = await executor
              .execute(graph, 'src', 'tgt', onProgress, regionsExcluded)
              .catch((err: unknown) => err);

            expect(error).toBeInstanceOf(ForgeAbortedError);
            expect(emailEnds()).toEqual([
              [
                'stopped',
                `EmailMessage: 2 on a case waiting for their tasks; stopped: 2 not sent${failedOnItsOwn}`,
              ],
            ]);
          });
        });
      });
    });

    describe("an event's who the event also invites", () => {
      const WHO = '003000000000001AAA';
      const EVENT = '00U000000000001AAA';
      const TO_THE_WHO = '0RE000000000001AAA';
      const PLATFORM_RELATION = '0RE000000000009AAA';

      /**
       * A contact, an event whose who it is, and the event's one relation to
       * it, a parent and an invitee at once, with `answer` — the invitee's
       * answer, field by field; a target that writes the event's relation to
       * its who as it takes the event, not an invitee, and describes
       * `IsInvitee` as `updateable`.
       */
      function invitedWho(updateable: boolean, answer: FakeRow = {}) {
        const run = fakeOrgs(
          {
            Contact: [{ Id: WHO, LastName: 'Who' }],
            Event: [{ Id: EVENT, Subject: 'Visit', WhoId: WHO }],
            EventRelation: [
              {
                Id: TO_THE_WHO,
                EventId: EVENT,
                RelationId: WHO,
                IsParent: true,
                IsInvitee: true,
                IsWhat: false,
                ...answer,
              },
            ],
          },
          {
            Contact: [idField, text('LastName')],
            Event: [idField, text('Subject'), lookup('WhoId', 'Contact')],
            EventRelation: [
              idField,
              lookup('EventId', 'Event', true),
              lookup('RelationId', 'Contact', true),
              text('IsParent'),
              { ...text('IsInvitee'), updateable },
              text('IsWhat'),
              ...Object.keys(answer).map((field) => text(field)),
            ],
          },
        );
        const target: Record<string, FakeRow[]> = { EventRelation: [] };
        const insert = run.orgDeps.insertRecords;
        run.orgDeps.insertRecords = async (org, object, records) => {
          const results = await insert(org, object, records);
          if (object === 'Event') {
            results.forEach((result, i) =>
              target['EventRelation'].push({
                Id: PLATFORM_RELATION,
                EventId: result.id,
                RelationId: String(records[i]['WhoId']),
              }),
            );
          }
          return results;
        };
        const query = run.orgDeps.queryRecords;
        run.orgDeps.queryRecords = async (org, soql, onTruncated) =>
          org === 'tgt' ? selectRows(target, soql) : query(org, soql, onTruncated);
        const graph = makeGraph(
          [makeNode('Contact'), makeNode('Event'), makeNode('EventRelation')],
          [
            edge('Contact', 'Event'),
            { ...edge('Event', 'EventRelation'), required: true },
            edge('Contact', 'EventRelation'),
          ],
        );
        return { ...run, graph };
      }
      const scoped = { rootRecordId: WHO, rootObjectApiName: 'Contact' };

      it('gives the relation it links for the who the invitee flag the source row had', async () => {
        // Linked to in place of the row, the who was no longer invited.
        const { orgDeps, graph, inserted, updated } = invitedWho(true);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph,
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(inserted['EventRelation'] ?? []).toEqual([]);
        expect(summary.remapTable[TO_THE_WHO]).toBe(PLATFORM_RELATION);
        expect(updated).toContainEqual({
          object: 'EventRelation',
          rows: [{ Id: PLATFORM_RELATION, IsInvitee: true }],
        });
        // The relation the platform wrote with the event the run inserted:
        // said so, never as one the target held before the run.
        expect(progressEvents.filter((e) => e.objectName === 'EventRelation').pop()).toMatchObject({
          status: 'done',
          message:
            'Completed EventRelation: 0 succeeded, 1 written by the platform with their event, 0 failed',
        });
        expect(summary.writtenByThePlatform).toEqual([{ objectApiName: 'EventRelation', rows: 1 }]);
        expect(summary.existingRecords.map((e) => e.objectApiName)).not.toContain('EventRelation');
        // The org deletes it with the event: a removal's preview names no
        // record that stays, and the verification counts it as the run's.
        expect(summary.withTheirRecordSourceIds).toEqual([TO_THE_WHO]);
        expect(
          forgeRunLinkedKept({
            idRemapTable: summary.remapTable,
            idRemapExisting: summary.existingSourceIds,
            idRemapCreated: summary.createdByObject,
            idRemapWithTheirRecord: summary.withTheirRecordSourceIds,
          }),
        ).toEqual([]);
      });

      it('says on the line that ends the relations when the target does not let the flag be updated', async () => {
        const { orgDeps, graph, updated } = invitedWho(false);

        await new ForgeExecutor(orgDeps).execute(graph, 'src', 'tgt', onProgress, scoped);

        expect(updated.filter((u) => u.object === 'EventRelation')).toEqual([]);
        expect(progressEvents.filter((e) => e.objectName === 'EventRelation').pop()).toMatchObject({
          status: 'done',
          message:
            'Completed EventRelation: 0 succeeded, 1 written by the platform with their event, 0 ' +
            'failed, 1 linked without IsInvitee: the target does not let it be updated',
        });
      });

      it('sends no update after the run is cancelled while the one giving the flag back is sent', async () => {
        // Refused for a status the target does not hold, the flag and the
        // status went again one at a time, after a cancel that came while the
        // target was answering: the update answered for its one relation, and
        // nothing asked the run.
        const TENTATIVE =
          'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Tentative';
        const { orgDeps, graph } = invitedWho(true, { Status: 'Tentative' });
        const executor = new ForgeExecutor(orgDeps);
        const sent: Array<Array<Record<string, unknown>>> = [];
        orgDeps.updateRecords = async (_org, object, rows) => {
          if (object === 'EventRelation') {
            sent.push(rows);
            executor.abort();
          }
          return rows.map((row) => ({
            id: String(row['Id']),
            success: object !== 'EventRelation',
            errors: object === 'EventRelation' ? [TENTATIVE] : [],
          }));
        };

        await executor
          .execute(graph, 'src', 'tgt', onProgress, scoped)
          .catch((err: unknown) => err);

        expect(sent).toEqual([[{ Id: PLATFORM_RELATION, IsInvitee: true, Status: 'Tentative' }]]);
        expect(progressEvents.filter((e) => e.objectName === 'EventRelation').pop()).toMatchObject({
          message:
            'Completed EventRelation: 0 succeeded, 1 written by the platform with their event, 0 ' +
            `failed, 1 linked without IsInvitee: the target refused the update, ${TENTATIVE}, ` +
            `1 linked without Status: the target refused the update, ${TENTATIVE}`,
        });
      });

      it('ends the relations on a line that says what the cancel kept back when it came as the flag went back', async () => {
        // The event also invites another contact, whose relation the run
        // inserts. Stopped at the checkpoint before that insert, the node
        // never ended: the relation it linked, and the flag the cancel kept
        // from it, were said nowhere, its last word that it was inserting.
        const OTHER = '003000000000002AAA';
        const tables: Record<string, FakeRow[]> = {
          Contact: [
            { Id: WHO, LastName: 'Who' },
            { Id: OTHER, LastName: 'Other' },
          ],
          Event: [{ Id: EVENT, Subject: 'Visit', WhoId: WHO }],
          EventRelation: [
            { Id: TO_THE_WHO, EventId: EVENT, RelationId: WHO, IsParent: true, IsInvitee: true },
            {
              Id: '0RE000000000002AAA',
              EventId: EVENT,
              RelationId: OTHER,
              IsParent: false,
              IsInvitee: true,
            },
          ],
        };
        const run = fakeOrgs(tables, {
          Contact: [idField, text('LastName')],
          Event: [idField, text('Subject'), lookup('WhoId', 'Contact')],
          EventRelation: [
            idField,
            lookup('EventId', 'Event', true),
            lookup('RelationId', 'Contact', true),
            text('IsParent'),
            { ...text('IsInvitee'), updateable: true },
          ],
        });
        const target: Record<string, FakeRow[]> = { EventRelation: [] };
        const insert = run.orgDeps.insertRecords;
        run.orgDeps.insertRecords = async (org, object, records) => {
          const results = await insert(org, object, records);
          if (object === 'Event') {
            results.forEach((result, i) =>
              target['EventRelation'].push({
                Id: PLATFORM_RELATION,
                EventId: result.id,
                RelationId: String(records[i]['WhoId']),
              }),
            );
          }
          return results;
        };
        // A run of whole tables: every row of each is read.
        run.orgDeps.queryRecords = async (org, soql) =>
          org === 'tgt'
            ? selectRows(target, soql)
            : (tables[/\bFROM (\w+)/.exec(soql)?.[1] ?? ''] ?? []).map((row) => ({ ...row }));
        const executor = new ForgeExecutor(run.orgDeps);
        run.orgDeps.updateRecords = async () => {
          // An update the cancel aborted answers for nothing.
          executor.abort();
          return [];
        };
        const graph = makeGraph(
          [makeNode('Contact'), makeNode('Event'), makeNode('EventRelation')],
          [
            edge('Contact', 'Event'),
            { ...edge('Event', 'EventRelation'), required: true },
            edge('Contact', 'EventRelation'),
          ],
        );

        const error = await executor
          .execute(graph, 'src', 'tgt', onProgress)
          .catch((err: unknown) => err);

        expect(error).toBeInstanceOf(ForgeAbortedError);
        expect(run.inserted['EventRelation'] ?? []).toEqual([]);
        expect(progressEvents.filter((e) => e.objectName === 'EventRelation').pop()).toMatchObject({
          status: 'stopped',
          progress: 100,
          message:
            'Stopped EventRelation: 0 succeeded, 1 written by the platform with their event, 0 ' +
            'failed, 1 not sent, 1 linked without IsInvitee: the run was cancelled before it was ' +
            'updated',
        });
      });
    });

    describe('what the run read of each object', () => {
      /**
       * The graph discovery builds around an account: the count of each node
       * is the whole table's, the one account among thousands and the contacts
       * of every account. Cases are left out, and nothing read points at a lead.
       */
      const graph = (): ForgeGraph =>
        makeGraph(
          [
            makeNode('Account', { recordCount: 16_000 }),
            makeNode('Contact', { recordCount: 48_000 }),
            makeNode('Case', { recordCount: 9_000, included: false }),
            makeNode('Lead', { recordCount: 12_000 }),
          ],
          [edge('Account', 'Contact')],
        );
      const tables = (): Record<string, FakeRow[]> => ({
        Account: [
          { Id: ACCOUNT, Name: 'Root' },
          { Id: ELSEWHERE_ACCOUNT, Name: 'Elsewhere' },
        ],
        Contact: [
          { Id: KEY_CONTACT, LastName: 'Key', AccountId: ACCOUNT },
          { Id: OTHER_CONTACT, LastName: 'Other', AccountId: ACCOUNT },
          { Id: ELSEWHERE_CONTACT, LastName: 'Elsewhere', AccountId: ELSEWHERE_ACCOUNT },
        ],
        Case: [{ Id: '500000000000001AAA', Subject: 'Left out', AccountId: ACCOUNT }],
        Lead: [{ Id: '00Q000000000001AAA', LastName: 'Unrelated' }],
      });
      const fields: Record<string, FieldInfo[]> = {
        Account: [idField, text('Name')],
        Contact: [idField, text('LastName'), lookup('AccountId', 'Account')],
        Case: [idField, text('Subject'), lookup('AccountId', 'Account')],
        Lead: [idField, text('LastName')],
      };
      const rooted = { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' };
      const readOf = (summary: { readByObject: Array<{ objectApiName: string; read: number }> }) =>
        Object.fromEntries(summary.readByObject.map((r) => [r.objectApiName, r.read]));

      it('counts the rows a record-scoped clone read of each object, not the rows discovery counted in its table', async () => {
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(summary.readByObject).toEqual([
          { objectApiName: 'Account', read: 1 },
          { objectApiName: 'Contact', read: 2 },
        ]);
        expect(inserted['Contact'].map((r) => r['LastName'])).toEqual(['Key', 'Other']);
      });

      it('counts what a dry run would insert of each object, as a real run reads it', async () => {
        const { orgDeps, inserted } = fakeOrgs(tables(), fields);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          { ...rooted, dryRun: true },
        );

        expect(summary.readByObject).toEqual([
          { objectApiName: 'Account', read: 1 },
          { objectApiName: 'Contact', read: 2 },
        ]);
        expect(summary.wouldInsertCount).toBe(3);
        expect(inserted).toEqual({});
      });

      it('counts every row a run that reads whole tables read of each object', async () => {
        const { orgDeps } = fakeOrgs(tables(), fields);
        // Read whole, a table comes back with no WHERE to select its rows.
        const everyRow = tables();
        orgDeps.queryRecords = async (_org, soql) =>
          (everyRow[/^SELECT .+ FROM (\w+)$/.exec(soql)?.[1] ?? ''] ?? []).map((row) => ({
            ...row,
          }));

        const summary = await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress);

        expect(readOf(summary)).toEqual({ Account: 2, Contact: 3, Lead: 1 });
      });

      it('counts the rows it read of an object the target then refused', async () => {
        const { orgDeps } = fakeOrgs(tables(), fields);
        const insert = orgDeps.insertRecords;
        orgDeps.insertRecords = async (org, object, rows) =>
          object === 'Contact'
            ? rows.map(() => ({ id: '', success: false, errors: ['INVALID_FIELD: refused'] }))
            : insert(org, object, rows);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(readOf(summary)).toEqual({ Account: 1, Contact: 2 });
        expect(summary.failedCount).toBe(2);
      });

      it('lists no object whose read failed: the run never learned how many rows the clone held of it', async () => {
        const { orgDeps } = fakeOrgs(tables(), fields);
        const query = orgDeps.queryRecords;
        orgDeps.queryRecords = async (org, soql, onTruncated) => {
          if (/\bFROM Contact\b/.test(soql)) {
            throw new Error('QUERY_TIMEOUT: the query ran for too long');
          }
          return query(org, soql, onTruncated);
        };

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(summary.readByObject).toEqual([{ objectApiName: 'Account', read: 1 }]);
      });

      /** A source read whole: each statement answers every row of its table, up to its LIMIT. */
      const readWhole = (orgDeps: ForgeExecutorDeps): void => {
        const everyRow = tables();
        orgDeps.queryRecords = async (_org, soql) => {
          const [, object = '', limit] = /^SELECT .+ FROM (\w+)(?: LIMIT (\d+))?$/.exec(soql) ?? [];
          return (everyRow[object] ?? [])
            .slice(0, limit === undefined ? undefined : Number(limit))
            .map((row) => ({ ...row }));
        };
      };

      /** Source reads that fail for `object`, and answer as they did for the others. */
      const failingReadsOf = (object: string, orgDeps: ForgeExecutorDeps): void => {
        const query = orgDeps.queryRecords;
        orgDeps.queryRecords = async (org, soql, onTruncated) => {
          if (new RegExp(`\\bFROM ${object}\\b`).test(soql)) {
            throw new Error('QUERY_TIMEOUT: the query ran for too long');
          }
          return query(org, soql, onTruncated);
        };
      };

      it('counts no record of an object a record-scoped clone could not read, and names the object', async () => {
        // Counted from the graph, the failed read of the account's contacts
        // was every contact of the org: 48 000 records the clone never meant
        // to read, on its results, the command's summary and the audit trail.
        const { orgDeps } = fakeOrgs(tables(), fields);
        failingReadsOf('Contact', orgDeps);

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(summary.failedCount).toBe(0);
        expect(summary.failedReads).toEqual(['Contact']);
        expect(summary.errors.filter((e) => e.objectApiName === 'Contact')).toEqual([
          {
            objectApiName: 'Contact',
            stage: 'query',
            failedCount: 0,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: '(stage failed before insert)',
                messages: ['QUERY_TIMEOUT: the query ran for too long'],
              },
            ],
          },
        ]);
        // The account was written: the run did part of its job.
        expect(finishedRunStatus(summary)).toBe('partial');
      });

      it('ends a record-scoped clone whose every read failed as a failure, with no record counted', async () => {
        const { orgDeps } = fakeOrgs(tables(), fields);
        orgDeps.queryRecords = async () => {
          throw new Error('INVALID_SESSION_ID: Session expired or invalid');
        };

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          rooted,
        );

        expect(summary.failedCount).toBe(0);
        expect(summary.failedReads).toEqual(['Account', 'Contact']);
        expect(finishedRunStatus(summary)).toBe('failure');
      });

      it('counts the table a run of whole tables meant to read of an object it could not read', async () => {
        // Read whole, the table discovery counted is what the read was to bring.
        const { orgDeps } = fakeOrgs(tables(), fields);
        readWhole(orgDeps);
        failingReadsOf('Contact', orgDeps);

        const summary = await new ForgeExecutor(orgDeps).execute(graph(), 'src', 'tgt', onProgress);

        expect(summary.failedCount).toBe(48_000);
        expect(summary.failedReads).toEqual(['Contact']);
        expect(summary.errors.find((e) => e.objectApiName === 'Contact')).toMatchObject({
          stage: 'query',
          failedCount: 48_000,
          attemptedCount: 48_000,
        });
      });

      it('counts no more of the table than the cap on each object, which its read carries', async () => {
        const { orgDeps } = fakeOrgs(tables(), fields);
        readWhole(orgDeps);
        failingReadsOf('Contact', orgDeps);
        const capped = { maxRecordsPerObject: 100 };

        const summary = await new ForgeExecutor(orgDeps).execute(
          graph(),
          'src',
          'tgt',
          onProgress,
          capped,
        );

        expect(summary.failedCount).toBe(100);
        expect(summary.errors.find((e) => e.objectApiName === 'Contact')).toMatchObject({
          failedCount: 100,
          attemptedCount: 100,
        });
      });

      it('ends a run of whole tables whose read failed as a failure, when the graph counted no row', async () => {
        // A starter template's graph counts none: the failed read added no
        // record, and the run that read nothing was called a success.
        const { orgDeps } = fakeOrgs(tables(), fields);
        readWhole(orgDeps);
        failingReadsOf('Account', orgDeps);

        const summary = await new ForgeExecutor(orgDeps).execute(
          makeGraph([makeNode('Account', { recordCount: 0 })]),
          'src',
          'tgt',
          onProgress,
        );

        expect(summary.failedCount).toBe(0);
        expect(summary.failedReads).toEqual(['Account']);
        expect(finishedRunStatus(summary)).toBe('failure');
      });
    });
  });

  describe('2-pass cycle FK update', () => {
    const ROOT_ID = '500XX00000000001AAA';

    it('issues a pass-2 UPDATE for FKs nullified during pass-1 insert', async () => {
      const updateRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['updateRecords']>>()
        .mockResolvedValue([{ id: '001NEW1', success: true, errors: [] }]);
      const depsCycle: ForgeExecutorDeps = { ...deps, updateRecords };
      const cycleExecutor = new ForgeExecutor(depsCycle);

      // 2-cycle: Account.PrimaryContactId references Contact, Contact.AccountId
      // references Account. Process root (Case) → seed Account in cache via FK
      // value extraction → process Account: AccountId NOT in remapper yet for
      // PrimaryContactId, so it gets nullified. After Contact is cloned, pass 2
      // patches PrimaryContactId on Account.
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact')],
        [
          {
            sourceObject: 'Contact',
            targetObject: 'Account',
            relationshipName: 'PrimaryContact',
            type: 'lookup',
          },
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
      );

      vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
        if (name === 'Account') {
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            {
              name: 'PrimaryContactId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Contact'],
            },
          ];
        }
        return [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          {
            name: 'AccountId',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['Account'],
          },
        ];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
        if (soql.includes('FROM Account')) return [{ Id: '001OLD1', PrimaryContactId: '003OLD1' }];
        if (soql.includes('FROM Contact')) return [{ Id: '003OLD1', AccountId: '001OLD1' }];
        return [];
      });
      vi.mocked(deps.insertRecords).mockImplementation(async (_o, name) => {
        if (name === 'Account') return [{ id: '001NEW1', success: true, errors: [] }];
        if (name === 'Contact') return [{ id: '003NEW1', success: true, errors: [] }];
        return [];
      });

      await cycleExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Account',
      });

      expect(updateRecords).toHaveBeenCalledTimes(1);
      const [, updateObject, updatePayload] = updateRecords.mock.calls[0];
      expect(updateObject).toBe('Account');
      expect(updatePayload[0]).toEqual({ Id: '001NEW1', PrimaryContactId: '003NEW1' });
    });

    it('does not call updateRecords when no FKs need patching', async () => {
      const updateRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['updateRecords']>>()
        .mockResolvedValue([]);
      const depsCycle: ForgeExecutorDeps = { ...deps, updateRecords };
      const cycleExecutor = new ForgeExecutor(depsCycle);

      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID }]);

      await cycleExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      expect(updateRecords).not.toHaveBeenCalled();
    });

    it('coalesces multiple nullified FKs on the same record into a single UPDATE call', async () => {
      const updateRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['updateRecords']>>()
        .mockResolvedValue([{ id: '001NEW1', success: true, errors: [] }]);
      const cycleExecutor = new ForgeExecutor({ ...deps, updateRecords });

      // Account has two FKs both pointing at Contact: PrimaryContactId AND
      // Backup_Contact__c. Both get nullified at insert (Contact not yet
      // cloned), then both must be patched in pass 2 — but in a single
      // UPDATE call to the same Account record.
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact')],
        [
          {
            sourceObject: 'Contact',
            targetObject: 'Account',
            relationshipName: 'PrimaryContact',
            type: 'lookup',
          },
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
      );

      vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
        if (name === 'Account') {
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            {
              name: 'PrimaryContactId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Contact'],
            },
            {
              name: 'Backup_Contact__c',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Contact'],
            },
          ];
        }
        return [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          {
            name: 'AccountId',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['Account'],
          },
        ];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
        if (soql.includes('FROM Account')) {
          return [{ Id: '001OLD1', PrimaryContactId: '003OLD1', Backup_Contact__c: '003OLD1' }];
        }
        if (soql.includes('FROM Contact')) return [{ Id: '003OLD1', AccountId: '001OLD1' }];
        return [];
      });
      vi.mocked(deps.insertRecords).mockImplementation(async (_o, name) => {
        if (name === 'Account') return [{ id: '001NEW1', success: true, errors: [] }];
        if (name === 'Contact') return [{ id: '003NEW1', success: true, errors: [] }];
        return [];
      });

      await cycleExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: '500XX00000000001AAA',
        rootObjectApiName: 'Account',
      });

      expect(updateRecords).toHaveBeenCalledTimes(1);
      const [, , payload] = updateRecords.mock.calls[0];
      expect(payload).toHaveLength(1);
      const merged = payload[0];
      expect(merged.Id).toBe('001NEW1');
      expect(merged.PrimaryContactId).toBe('003NEW1');
      expect(merged.Backup_Contact__c).toBe('003NEW1');
    });

    it('says a lookup at a record never cloned left empty, in a note that counts no row, and owes the second pass nothing', async () => {
      // The contact is outside the clone: the account went in, its lookup
      // empty, and nothing failed. Said as a cycle's lookup that could not be
      // resolved, with a failed count, it read as rows the run had lost.
      const updateRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['updateRecords']>>()
        .mockResolvedValue([]);
      const depsCycle: ForgeExecutorDeps = { ...deps, updateRecords };
      const cycleExecutor = new ForgeExecutor(depsCycle);

      const graph = makeGraph([makeNode('Account')]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'PrimaryContactId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Contact'],
        },
      ]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: '001OLD1', PrimaryContactId: '003ORPHAN' },
      ]);

      const summary = await cycleExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Account',
      });

      expect(summary.errors).toEqual([
        leftEmptyOutsideTheClone('Account', 'PrimaryContactId', 'Contact', 1),
      ]);
      expect(summary.failedCount).toBe(0);
      expect(finishedRunStatus(summary)).toBe('success');
      expect(updateRecords).not.toHaveBeenCalled();
      expect(progressEvents.some((e) => e.objectName === '__pass2__')).toBe(false);
    });

    it('still reports, as the second pass did, a lookup at a record the run read and could not write', async () => {
      // The key contact is in the clone and was refused, its sibling written,
      // so the contact object did not fail whole: the lookup at it is left
      // empty for want of a record the run failed to write, which is no note.
      const updateRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['updateRecords']>>()
        .mockResolvedValue([]);
      const CONTACT_ID = '003000000000001AAA';
      const cycleExecutor = new ForgeExecutor({
        ...deps,
        updateRecords,
        describeFields: vi.fn(async (_org: string, object: string) =>
          object === 'Account'
            ? [
                { name: 'Id', queryable: true, createable: false, isReference: false },
                { name: 'Name', queryable: true, createable: true, isReference: false },
                {
                  name: 'Primary_Contact__c',
                  queryable: true,
                  createable: true,
                  isReference: true,
                  referenceTo: ['Contact'],
                },
              ]
            : [
                { name: 'Id', queryable: true, createable: false, isReference: false },
                { name: 'LastName', queryable: true, createable: true, isReference: false },
                {
                  name: 'AccountId',
                  queryable: true,
                  createable: true,
                  isReference: true,
                  referenceTo: ['Account'],
                },
              ],
        ),
        queryRecords: vi.fn(async (_org: string, soql: string) =>
          selectRows(
            {
              Account: [{ Id: ROOT_ID, Name: 'Acme', Primary_Contact__c: CONTACT_ID }],
              Contact: [
                { Id: CONTACT_ID, LastName: 'Key', AccountId: ROOT_ID },
                { Id: '003000000000002AAA', LastName: 'Other', AccountId: ROOT_ID },
              ],
            },
            soql,
          ),
        ),
        insertRecords: vi.fn(
          async (_org: string, object: string, rows: Record<string, unknown>[]) =>
            object === 'Account'
              ? [{ id: '001NEW1', success: true, errors: [] }]
              : rows.map((row) =>
                  row['LastName'] === 'Key'
                    ? { id: '', success: false, errors: ['INVALID_EMAIL_ADDRESS: bad'] }
                    : { id: '003NEW2', success: true, errors: [] },
                ),
        ),
      });
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Contact')],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
          {
            sourceObject: 'Contact',
            targetObject: 'Account',
            relationshipName: 'PrimaryContact',
            type: 'lookup',
          },
        ],
      );

      const summary = await cycleExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Account',
      });

      const pass2 = summary.errors.find((e) => e.objectApiName === '__pass2__');
      expect(pass2?.failedCount).toBe(1);
      expect(pass2?.samples[0].messages).toEqual([
        `Lookup 'Primary_Contact__c' left empty: the Contact it points at (source ${CONTACT_ID}) was not written by this run.`,
        `Contact ${CONTACT_ID}: INVALID_EMAIL_ADDRESS: bad`,
      ]);
      expect(summary.errors.some((e) => e.stage === 'scope' && e.objectApiName === 'Account')).toBe(
        false,
      );
    });

    describe('in a run that reads whole tables', () => {
      const ACCOUNT = '001000000000001AAA';
      const CONTACT = '003000000000001AAA';
      const TERRITORY = 'a0T000000000001AAA';
      const reference = (name: string, target: string): FieldInfo => ({
        name,
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: [target],
      });

      /**
       * An account naming its primary contact, and the contact under it: a
       * cycle, written account first. A run of whole tables keeps the ids of
       * what it does not write that the target holds — the account's
       * territory — by default.
       */
      async function accountsAndContacts() {
        const tables: Record<string, Array<Record<string, unknown>>> = {
          Account: [
            { Id: ACCOUNT, Name: 'Acme', Primary_Contact__c: CONTACT, Territory__c: TERRITORY },
          ],
          Contact: [{ Id: CONTACT, LastName: 'Doe', AccountId: ACCOUNT }],
        };
        const fields: Record<string, FieldInfo[]> = {
          Account: [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'Name', queryable: true, createable: true, isReference: false },
            reference('Primary_Contact__c', 'Contact'),
            reference('Territory__c', 'Territory__c'),
          ],
          Contact: [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'LastName', queryable: true, createable: true, isReference: false },
            reference('AccountId', 'Account'),
          ],
        };
        vi.mocked(deps.describeFields).mockImplementation(async (_org, object) => fields[object]);
        vi.mocked(deps.queryRecords).mockImplementation(async (org, soql) => {
          const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
          if (org === 'src') return (tables[object] ?? []).map((row) => ({ ...row }));
          // The target holds the territory, asked for by id.
          return object === 'Territory__c' && soql.includes(`'${TERRITORY}'`)
            ? [{ Id: TERRITORY }]
            : [];
        });
        vi.mocked(deps.insertRecords).mockImplementation(async (_org, object, rows) =>
          rows.map((_, i) => ({ id: `${object}NEW${i}`, success: true, errors: [] })),
        );
        const updateRecords = vi.fn<NonNullable<ForgeExecutorDeps['updateRecords']>>(
          async (_org, _object, rows) =>
            rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
        );
        const graph = makeGraph(
          [makeNode('Account', { recordCount: 1 }), makeNode('Contact', { recordCount: 1 })],
          [
            {
              sourceObject: 'Account',
              targetObject: 'Contact',
              relationshipName: 'Contacts',
              type: 'lookup',
            },
            {
              sourceObject: 'Contact',
              targetObject: 'Account',
              relationshipName: 'PrimaryContact',
              type: 'lookup',
            },
          ],
        );

        const summary = await new ForgeExecutor({ ...deps, updateRecords }).execute(
          graph,
          'src',
          'tgt',
          onProgress,
        );
        const sent = (object: string): Array<Record<string, unknown>> =>
          vi
            .mocked(deps.insertRecords)
            .mock.calls.filter((call) => call[1] === object)
            .flatMap((call) => call[2]);
        return { summary, sent, updateRecords };
      }

      it('leaves the lookup at a record written later empty at insert, and fills it in with the copy', async () => {
        // Sent with the source's id, as ids are kept in such a run, the lookup
        // named a contact the target never received — refused with the whole
        // account — or, in a sandbox refreshed from the same production, the
        // target's own contact rather than the one the run wrote. The plan
        // says the second pass fills it in; nothing ever did.
        const { summary, sent, updateRecords } = await accountsAndContacts();

        expect(sent('Account')[0]).not.toHaveProperty('Primary_Contact__c');
        expect(updateRecords).toHaveBeenCalledWith('tgt', 'Account', [
          { Id: 'AccountNEW0', Primary_Contact__c: 'ContactNEW0' },
        ]);
        expect(sent('Contact')[0]).toMatchObject({ AccountId: 'AccountNEW0' });
        expect(summary.errors).toEqual([]);
      });

      it('still keeps the id of a record the run does not write, which the target holds', async () => {
        const { sent } = await accountsAndContacts();

        expect(sent('Account')[0]?.['Territory__c']).toBe(TERRITORY);
      });
    });
  });

  describe('upsert mode (auto via externalId)', () => {
    const ROOT_ID = '500XX00000000001AAA';

    it('uses upsertRecords when upsertMode=auto and an externalId field exists', async () => {
      const upsertRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['upsertRecords']>>()
        .mockResolvedValue([{ id: '500NEW1', success: true, errors: [] }]);
      const cycleExecutor = new ForgeExecutor({ ...deps, upsertRecords });

      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, ExternalKey__c: 'KEY-001', Subject: 'Test' },
      ]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Subject', queryable: true, createable: true, isReference: false },
        {
          name: 'ExternalKey__c',
          queryable: true,
          createable: true,
          isReference: false,
          externalId: true,
        },
      ]);

      await cycleExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        upsertMode: 'auto',
      });

      expect(upsertRecords).toHaveBeenCalledTimes(1);
      const [, , externalIdField, payload] = upsertRecords.mock.calls[0];
      expect(externalIdField).toBe('ExternalKey__c');
      expect(payload[0].ExternalKey__c).toBe('KEY-001');
      expect(deps.insertRecords).not.toHaveBeenCalled();
    });

    it('counts a record the upsert matched by its external id as updated, not created', async () => {
      const upsertRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['upsertRecords']>>()
        .mockResolvedValue([{ id: '500HELD', success: true, created: false, errors: [] }]);
      const upsertExecutor = new ForgeExecutor({ ...deps, upsertRecords });

      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, ExternalKey__c: 'KEY-001', Subject: 'Test' },
      ]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Subject', queryable: true, createable: true, isReference: false },
        {
          name: 'ExternalKey__c',
          queryable: true,
          createable: true,
          isReference: false,
          externalId: true,
        },
      ]);

      const summary = await upsertExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        upsertMode: 'auto',
      });

      expect(summary.successCount).toBe(0);
      expect(summary.updatedCount).toBe(1);
      expect(summary.remapTable[ROOT_ID]).toBe('500HELD');
      expect(summary.remapByObject).toEqual([
        { objectApiName: 'Case', created: 0, linked: 0, updated: 1 },
      ]);
      // What removing the run's records reads: the record it wrote over is not there.
      expect(summary.createdByObject).toEqual([]);
      const done = progressEvents.find((e) => e.objectName === 'Case' && e.status === 'done');
      expect(done?.message).toBe(
        'Completed Case: 0 succeeded, 1 updated through their external id (a field empty in ' +
          "the source, or that only an insert sets, keeps the target's value), 0 failed",
      );
    });

    it('tells the table rows the run created from the ones an upsert wrote over', async () => {
      const MATCHED_ID = '500XX00000000002AAA';
      const upsertRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['upsertRecords']>>()
        .mockResolvedValue([
          { id: '500NEW', success: true, created: true, errors: [] },
          { id: '500HELD', success: true, created: false, errors: [] },
        ]);
      const upsertExecutor = new ForgeExecutor({ ...deps, upsertRecords });
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, ExternalKey__c: 'KEY-001', Subject: 'Created' },
        { Id: MATCHED_ID, ExternalKey__c: 'KEY-002', Subject: 'Matched' },
      ]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Subject', queryable: true, createable: true, isReference: false },
        {
          name: 'ExternalKey__c',
          queryable: true,
          createable: true,
          isReference: false,
          externalId: true,
        },
      ]);

      const summary = await upsertExecutor.execute(
        makeGraph([makeNode('Case')]),
        'src',
        'tgt',
        onProgress,
        { rootRecordId: ROOT_ID, rootObjectApiName: 'Case', upsertMode: 'auto' },
      );

      expect(summary.updatedSourceIds).toEqual([MATCHED_ID]);
      // The table less the rows the target held and the ones written over:
      // exactly what the run created.
      const notCreated = new Set([...summary.existingSourceIds, ...summary.updatedSourceIds]);
      expect(Object.keys(summary.remapTable).filter((id) => !notCreated.has(id))).toEqual(
        summary.createdByObject.flatMap((object) => object.sourceIds),
      );
      expect(summary.createdByObject).toEqual([{ objectApiName: 'Case', sourceIds: [ROOT_ID] }]);
    });

    it('falls back to insert when no externalId field is present', async () => {
      const upsertRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['upsertRecords']>>()
        .mockResolvedValue([]);
      const cycleExecutor = new ForgeExecutor({ ...deps, upsertRecords });

      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID, Subject: 'Test' }]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Subject', queryable: true, createable: true, isReference: false },
      ]);

      await cycleExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        upsertMode: 'auto',
      });

      expect(upsertRecords).not.toHaveBeenCalled();
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
    });

    it('always inserts when upsertMode is undefined (back-compat)', async () => {
      const upsertRecords = vi
        .fn<NonNullable<ForgeExecutorDeps['upsertRecords']>>()
        .mockResolvedValue([]);
      const cycleExecutor = new ForgeExecutor({ ...deps, upsertRecords });

      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID, ExternalKey__c: 'KEY-001' }]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'ExternalKey__c',
          queryable: true,
          createable: true,
          isReference: false,
          externalId: true,
        },
      ]);

      await cycleExecutor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        // no upsertMode — defaults to insert
      });

      expect(upsertRecords).not.toHaveBeenCalled();
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
    });
  });

  describe('single-hop orphan parent expansion', () => {
    const ROOT_ID = '500XX00000000001AAA';

    it('fetches+inserts the missing parent when expandOrphanParents=true and patches the child FK', async () => {
      // Asset has Account as a *required* FK pointing at an Account that
      // wasn't in the discovery graph. With expandOrphanParents=true the
      // executor pulls that Account from source, inserts it on target,
      // and the Asset insert then includes the new mapped AccountId.
      const graph = makeGraph([makeNode('Asset')]);
      vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
        if (name === 'Asset') {
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'Name', queryable: true, createable: true, isReference: false },
            {
              name: 'AccountId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Account'],
              nillable: false,
            },
          ];
        }
        return [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          { name: 'Name', queryable: true, createable: true, isReference: false },
        ];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
        if (soql.includes('FROM Asset'))
          return [{ Id: '02iOLD1', Name: 'BMW X6', AccountId: '001AP00ORPHAN12' }];
        if (soql.includes('FROM Account'))
          return [{ Id: '001AP00ORPHAN12', Name: 'Acme Insurance' }];
        return [];
      });
      vi.mocked(deps.insertRecords).mockImplementation(async (_o, name) => {
        if (name === 'Asset') return [{ id: '02iNEW1', success: true, errors: [] }];
        if (name === 'Account') return [{ id: '001NEW_EXPANDED', success: true, errors: [] }];
        return [];
      });

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Asset',
        expandOrphanParents: true,
      });

      const accountInsert = vi
        .mocked(deps.insertRecords)
        .mock.calls.find((c) => c[1] === 'Account');
      expect(accountInsert).toBeDefined();
      const assetInsert = vi.mocked(deps.insertRecords).mock.calls.find((c) => c[1] === 'Asset');
      expect(assetInsert).toBeDefined();
      expect(assetInsert![2][0].AccountId).toBe('001NEW_EXPANDED');
      expect(
        summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__'),
      ).toBeUndefined();
    });

    it('anonymizes an expanded parent with the fields selected on its object', async () => {
      // Account is in the graph, left out of the copy: its selection still
      // says what of an Account is personal, and a parent fetched from
      // outside the scope carries it like any other row.
      const graph = makeGraph([makeNode('Asset'), makeNode('Account', { included: false })]);
      vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
        if (name === 'Asset') {
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            {
              name: 'AccountId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Account'],
              nillable: false,
            },
          ];
        }
        return [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          { name: 'Name', queryable: true, createable: true, isReference: false, type: 'string' },
          { name: 'Phone', queryable: true, createable: true, isReference: false, type: 'phone' },
        ];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
        if (soql.includes('FROM Asset')) return [{ Id: '02iOLD1', AccountId: '001AP00ORPHAN12' }];
        if (soql.includes('FROM Account'))
          return [{ Id: '001AP00ORPHAN12', Name: 'Parent', Phone: '0102030405' }];
        return [];
      });
      vi.mocked(deps.insertRecords).mockImplementation(async (_o, name) => [
        { id: name === 'Account' ? '001NEW_EXPANDED' : '02iNEW1', success: true, errors: [] },
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Asset',
        expandOrphanParents: true,
        anonymization: { fields: { Account: ['Phone'] }, methods: { phone: 'redact' } },
      });

      const accountInsert = vi
        .mocked(deps.insertRecords)
        .mock.calls.find((c) => c[1] === 'Account');
      expect(accountInsert?.[2]).toEqual([{ Name: 'Parent', Phone: '[REDACTED]' }]);
    });

    describe('an expanded parent of an object the graph has no node for', () => {
      /** Asset with a required Account the graph does not reach. */
      function assetWithOrphanAccount(): void {
        vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
          if (name === 'Asset') {
            return [
              { name: 'Id', queryable: true, createable: false, isReference: false },
              {
                name: 'AccountId',
                queryable: true,
                createable: true,
                isReference: true,
                referenceTo: ['Account'],
                nillable: false,
              },
            ];
          }
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            { name: 'Name', queryable: true, createable: true, isReference: false, type: 'string' },
            { name: 'Phone', queryable: true, createable: true, isReference: false, type: 'phone' },
          ];
        });
        vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
          if (soql.includes('FROM Asset'))
            return [
              { Id: '02iOLD1', AccountId: '001AP00ORPHAN12' },
              { Id: '02iOLD2', AccountId: '001AP00ORPHAN13' },
            ];
          if (soql.includes("'001AP00ORPHAN12'"))
            return [{ Id: '001AP00ORPHAN12', Name: 'Parent', Phone: '0102030405' }];
          if (soql.includes("'001AP00ORPHAN13'"))
            return [{ Id: '001AP00ORPHAN13', Name: 'Other', Phone: '0607080910' }];
          return [];
        });
        vi.mocked(deps.insertRecords).mockImplementation(async (_o, name, records) =>
          records.map((_, i) => ({
            id: name === 'Account' ? `001NEW_EXPANDED${i}` : `02iNEW${i}`,
            success: true,
            errors: [],
          })),
        );
      }

      /** What the run's detector names: the phone fields. */
      const phones = vi.fn((fields: Array<{ name: string; type: string }>) =>
        fields.filter((f) => f.type === 'phone').map((f) => f.name),
      );

      beforeEach(() => {
        phones.mockClear();
      });

      it('anonymizes the fields the run’s detector names on it', async () => {
        assetWithOrphanAccount();

        await executor.execute(makeGraph([makeNode('Asset')]), 'src', 'tgt', onProgress, {
          rootRecordId: ROOT_ID,
          rootObjectApiName: 'Asset',
          expandOrphanParents: true,
          // Asset's node was described and selects nothing; Account has none.
          anonymization: {
            fields: { Asset: [] },
            methods: { phone: 'redact' },
            personalFieldsOf: phones,
          },
        });

        const accountInserts = vi
          .mocked(deps.insertRecords)
          .mock.calls.filter((c) => c[1] === 'Account')
          .flatMap((c) => c[2]);
        expect(accountInserts).toEqual([
          { Name: 'Parent', Phone: '[REDACTED]' },
          { Name: 'Other', Phone: '[REDACTED]' },
        ]);
        // Named once for the object, not once per parent fetched.
        expect(phones).toHaveBeenCalledTimes(1);
      });

      it('says in its summary the fields it anonymized as it wrote, the detector’s on the parent', async () => {
        // The graph names nothing of an object no node knows the fields of:
        // the verification of the values read none of its copies, and said
        // every copy was read.
        assetWithOrphanAccount();

        const summary = await executor.execute(
          makeGraph([makeNode('Asset')]),
          'src',
          'tgt',
          onProgress,
          {
            rootRecordId: ROOT_ID,
            rootObjectApiName: 'Asset',
            expandOrphanParents: true,
            anonymization: {
              fields: { Asset: [] },
              methods: { phone: 'redact' },
              personalFieldsOf: phones,
            },
          },
        );

        expect(summary.anonymizedAsWritten).toEqual([
          { objectApiName: 'Account', fields: ['Phone'] },
        ]);
      });

      it('names no field anonymized as written of a run that does not anonymize', async () => {
        assetWithOrphanAccount();

        const summary = await executor.execute(
          makeGraph([makeNode('Asset')]),
          'src',
          'tgt',
          onProgress,
          { rootRecordId: ROOT_ID, rootObjectApiName: 'Asset', expandOrphanParents: true },
        );

        expect(summary).not.toHaveProperty('anonymizedAsWritten');
      });

      it('writes its phone a fictional number when the run does not anonymize, as the run’s rows', async () => {
        assetWithOrphanAccount();

        const summary = await executor.execute(
          makeGraph([makeNode('Asset')]),
          'src',
          'tgt',
          onProgress,
          { rootRecordId: ROOT_ID, rootObjectApiName: 'Asset', expandOrphanParents: true },
        );

        const accountInsert = vi
          .mocked(deps.insertRecords)
          .mock.calls.find((c) => c[1] === 'Account');
        expect(accountInsert?.[2]).toEqual([
          { Name: 'Parent', Phone: expect.stringMatching(/^063998\d{4}$/) },
        ]);
        expect(summary.contactPoints?.fields).toContainEqual({
          objectApiName: 'Account',
          field: 'Phone',
          kind: 'phone',
          values: 2,
        });
      });

      it('writes it as the source holds it when the run keeps contact points and does not anonymize', async () => {
        assetWithOrphanAccount();

        await executor.execute(makeGraph([makeNode('Asset')]), 'src', 'tgt', onProgress, {
          rootRecordId: ROOT_ID,
          rootObjectApiName: 'Asset',
          expandOrphanParents: true,
          keepContactPoints: true,
        });

        const accountInsert = vi
          .mocked(deps.insertRecords)
          .mock.calls.find((c) => c[1] === 'Account');
        expect(accountInsert?.[2]).toEqual([{ Name: 'Parent', Phone: '0102030405' }]);
      });

      it('keeps what a node says of its object over the detector, down to an empty selection', async () => {
        assetWithOrphanAccount();

        await executor.execute(
          makeGraph([makeNode('Asset'), makeNode('Account', { included: false })]),
          'src',
          'tgt',
          onProgress,
          {
            rootRecordId: ROOT_ID,
            rootObjectApiName: 'Asset',
            expandOrphanParents: true,
            anonymization: {
              fields: { Asset: [], Account: [] },
              methods: { phone: 'redact' },
              personalFieldsOf: phones,
            },
          },
        );

        const accountInsert = vi
          .mocked(deps.insertRecords)
          .mock.calls.find((c) => c[1] === 'Account');
        // Not redacted: only neutralized, as a field nobody selected is.
        expect(accountInsert?.[2]).toEqual([
          { Name: 'Parent', Phone: expect.stringMatching(/^063998\d{4}$/) },
        ]);
        expect(phones).not.toHaveBeenCalled();
      });
    });

    it('respects maxOrphanParentExpansions cap', async () => {
      const graph = makeGraph([makeNode('Asset', { recordCount: 3 })]);
      vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
        if (name === 'Asset') {
          return [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            {
              name: 'AccountId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Account'],
              nillable: false,
            },
          ];
        }
        return [{ name: 'Id', queryable: true, createable: false, isReference: false }];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
        if (soql.includes('FROM Asset'))
          // Real 15-character Ids: expansion refuses anything else before
          // fetching, which is how this test used to pass with zero inserts.
          return [
            { Id: '02iA', AccountId: '001AP00ORPHAN01' },
            { Id: '02iB', AccountId: '001AP00ORPHAN02' },
            { Id: '02iC', AccountId: '001AP00ORPHAN03' },
          ];
        if (soql.includes('FROM Account')) {
          // each parent fetch returns one row
          return [{ Id: 'matched', Name: 'X' }];
        }
        return [];
      });
      vi.mocked(deps.insertRecords).mockImplementation(async (_o, name) => {
        if (name === 'Account') return [{ id: 'newAcc', success: true, errors: [] }];
        return [];
      });

      // A run of whole tables: a record-scoped run reads such parents by id
      // itself, before its writes, and the expansion finds them written.
      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        expandOrphanParents: true,
        maxOrphanParentExpansions: 2, // only 2 of the 3 orphans get expanded
      });

      const accountInserts = vi
        .mocked(deps.insertRecords)
        .mock.calls.filter((c) => c[1] === 'Account');
      expect(accountInserts).toHaveLength(2);
      // The third goes said, with the cap that left it: the run's result names it.
      expect(summary.orphanParentsCapped).toEqual({ cap: 2, notCopied: 1, objects: ['Account'] });
    });

    it('does nothing when expandOrphanParents is false (back-compat)', async () => {
      const graph = makeGraph([makeNode('Asset')]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'AccountId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Account'],
          nillable: false,
        },
      ]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: '02iA', AccountId: '001ORPHAN' }]);

      // A run of whole tables: a record-scoped run reads a required parent
      // outside the graph by id whether this is set or not.
      await executor.execute(graph, 'src', 'tgt', onProgress, {});

      const accountInsert = vi
        .mocked(deps.insertRecords)
        .mock.calls.find((c) => c[1] === 'Account');
      expect(accountInsert).toBeUndefined();
    });
  });

  describe('orphan FK handling (referenceFallback)', () => {
    const ROOT_ID = '500XX00000000001AAA';

    it('omits reference fields whose value is not in the remapper (default in scoped mode)', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, OwnerId: '005USER1', AccountId: '001UNCLONED' },
      ]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'OwnerId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['User'],
        },
        {
          name: 'AccountId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['Account'],
        },
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      const insertCall = vi.mocked(deps.insertRecords).mock.calls[0];
      expect(insertCall).toBeDefined();
      const inserted = insertCall![2][0];
      // Orphaned FKs are OMITTED from the payload entirely so Salesforce can
      // auto-fill required fields like OwnerId. Sending an explicit `null`
      // would make the platform reject the insert with INVALID_CROSS_REFERENCE_KEY.
      expect('OwnerId' in inserted).toBe(false);
      expect('AccountId' in inserted).toBe(false);
    });

    it('preserves RecordTypeId even when no remap entry exists', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, RecordTypeId: '012XXXXXXXXXXXX' },
      ]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'RecordTypeId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['RecordType'],
        },
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      const inserted = vi.mocked(deps.insertRecords).mock.calls[0]![2][0];
      expect(inserted.RecordTypeId).toBe('012XXXXXXXXXXXX');
    });

    it('keeps original FK values when referenceFallback="keep"', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID, OwnerId: '005USER1' }]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'OwnerId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['User'],
        },
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        referenceFallback: 'keep',
      });

      const inserted = vi.mocked(deps.insertRecords).mock.calls[0]![2][0];
      expect(inserted.OwnerId).toBe('005USER1');
    });

    it('legacy non-scoped mode defaults to "keep" — back-compat', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID, OwnerId: '005USER1' }]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'OwnerId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['User'],
        },
      ]);

      // No options → legacy mode
      await executor.execute(graph, 'src', 'tgt', onProgress);

      const inserted = vi.mocked(deps.insertRecords).mock.calls[0]![2][0];
      expect(inserted.OwnerId).toBe('005USER1');
    });
  });

  describe('maxRecordsPerObject (sampling cap)', () => {
    const ROOT_ID = '500XX00000000001AAA';

    it('appends LIMIT N+1 to scoped SOQL when maxRecordsPerObject is set: a row past the cap says the object holds more', async () => {
      const graph = makeGraph([makeNode('Case')]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        maxRecordsPerObject: 50,
      });

      const queryCalls = vi.mocked(deps.queryRecords).mock.calls;
      expect(queryCalls[0][1]).toContain('LIMIT 51');
    });

    it('does not append LIMIT when maxRecordsPerObject is undefined or 0', async () => {
      const graph = makeGraph([makeNode('Case')]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });
      const noLimitCalls = vi.mocked(deps.queryRecords).mock.calls;
      expect(noLimitCalls[0][1]).not.toContain('LIMIT');

      vi.mocked(deps.queryRecords).mockClear();

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        maxRecordsPerObject: 0,
      });
      const zeroLimitCalls = vi.mocked(deps.queryRecords).mock.calls;
      expect(zeroLimitCalls[0][1]).not.toContain('LIMIT');
    });

    it('says which objects a read stopped at the cap with rows left, and writes none past it', async () => {
      const graph = makeGraph([makeNode('Case')]);
      // The org answers the one row past the cap the statement asks for.
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, Name: 'Root' },
        { Id: '500XX00000000002AAA', Name: 'Second' },
        { Id: '500XX00000000003AAA', Name: 'Third' },
      ]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        maxRecordsPerObject: 2,
      });

      expect(summary.cappedObjects).toEqual({ perObject: 2, objects: ['Case'] });
      const written = vi.mocked(deps.insertRecords).mock.calls.flatMap((call) => call[2]);
      expect(written.map((row) => row['Name'])).toEqual(['Root', 'Second']);
    });

    it('says nothing of the cap when no read reached it', async () => {
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, Name: 'Root' },
        { Id: '500XX00000000002AAA', Name: 'Second' },
      ]);

      const summary = await executor.execute(
        makeGraph([makeNode('Case')]),
        'src',
        'tgt',
        onProgress,
        {
          rootRecordId: ROOT_ID,
          rootObjectApiName: 'Case',
          maxRecordsPerObject: 2,
        },
      );

      expect(summary.cappedObjects).toBeUndefined();
    });
  });

  describe('RecordType mapping', () => {
    const ROOT_ID = '500XX00000000001AAA';
    const SOURCE_RT = '012SOURCE000001';
    const TARGET_RT = '012TARGET000001';

    it('translates RecordTypeId from source to target via mapping', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, RecordTypeId: SOURCE_RT, Name: 'X' },
      ]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        { name: 'Name', queryable: true, createable: true, isReference: false },
        {
          name: 'RecordTypeId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['RecordType'],
        },
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        recordTypeMappings: [
          { sourceId: SOURCE_RT, targetId: TARGET_RT, developerName: 'CaseStandard' },
        ],
      });

      const inserted = vi.mocked(deps.insertRecords).mock.calls[0]![2][0];
      expect(inserted.RecordTypeId).toBe(TARGET_RT);
    });

    it('leaves RecordTypeId unchanged when no mapping is provided', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID, RecordTypeId: SOURCE_RT }]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'RecordTypeId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['RecordType'],
        },
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
      });

      const inserted = vi.mocked(deps.insertRecords).mock.calls[0]![2][0];
      expect(inserted.RecordTypeId).toBe(SOURCE_RT);
    });

    it('leaves unmatched RecordTypeId untouched (developerName not in mapping)', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, RecordTypeId: '012UNKNOWN0000' },
      ]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'RecordTypeId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['RecordType'],
        },
      ]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        recordTypeMappings: [
          { sourceId: SOURCE_RT, targetId: TARGET_RT, developerName: 'CaseStandard' },
        ],
      });

      const inserted = vi.mocked(deps.insertRecords).mock.calls[0]![2][0];
      expect(inserted.RecordTypeId).toBe('012UNKNOWN0000');
    });

    it('warns once per object about a RecordTypeId the target org has no match for', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([
        { Id: ROOT_ID, RecordTypeId: '012UNKNOWN0000' },
        { Id: '500XX00000000002AAA', RecordTypeId: '012UNKNOWN0000' },
        { Id: '500XX00000000003AAA', RecordTypeId: SOURCE_RT },
      ]);
      vi.mocked(deps.insertRecords).mockImplementation(async (_o, _n, recs) =>
        recs.map((_, i) => ({ id: `500NEW${i}`, success: true, errors: [] })),
      );
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'RecordTypeId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['RecordType'],
        },
      ]);
      vi.mocked(logger.warn).mockClear();

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        recordTypeMappings: [
          { sourceId: SOURCE_RT, targetId: TARGET_RT, developerName: 'CaseStandard' },
        ],
      });

      const warnings = vi
        .mocked(logger.warn)
        .mock.calls.map((c) => c[0])
        .filter((m) => m.includes('RecordTypeId'));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('Case');
      expect(warnings[0]).toContain('012UNKNOWN0000');
      const written = vi.mocked(deps.insertRecords).mock.calls[0]![2];
      expect(written.map((r) => r.RecordTypeId)).toEqual([
        '012UNKNOWN0000',
        '012UNKNOWN0000',
        TARGET_RT,
      ]);
    });

    it('warns about untranslated record types even when the target org shares none', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID, RecordTypeId: SOURCE_RT }]);
      vi.mocked(deps.describeFields).mockResolvedValue([
        { name: 'Id', queryable: true, createable: false, isReference: false },
        {
          name: 'RecordTypeId',
          queryable: true,
          createable: true,
          isReference: true,
          referenceTo: ['RecordType'],
        },
      ]);
      vi.mocked(logger.warn).mockClear();

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        recordTypeMappings: [],
      });

      expect(vi.mocked(logger.warn).mock.calls.some((c) => c[0].includes(SOURCE_RT))).toBe(true);
    });
  });

  describe('dryRun mode', () => {
    const ROOT_ID = '500XX00000000001AAA';

    it('should query source records but never call insertRecords', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID, Name: 'Test' }]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        dryRun: true,
      });

      expect(deps.queryRecords).toHaveBeenCalled();
      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(summary.remapCount).toBe(0);
    });

    it('counts what a dry run would insert under its own name, and nothing as created', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID, Name: 'Test' }]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        dryRun: true,
      });

      expect(summary.successCount).toBe(0);
      expect(summary.wouldInsertCount).toBe(1);
    });

    it('says what a read brings as a step, and ends the object on its simulated write', async () => {
      const graph = makeGraph([makeNode('Case')]);
      vi.mocked(deps.queryRecords).mockResolvedValue([{ Id: ROOT_ID }]);

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        dryRun: true,
      });

      const dryRunEvent = progressEvents.find((e) => e.message.includes('[dry-run]'));
      expect(dryRunEvent?.status).toBe('running');
      expect(progressEvents.at(-1)).toMatchObject({
        objectName: 'Case',
        status: 'done',
        message: 'Simulated Case: 1 would be inserted, 0 failed',
      });
    });

    it('should still populate scope cache so downstream nodes can scope', async () => {
      const graph = makeGraph(
        [makeNode('Case'), makeNode('CaseHistory')],
        [
          {
            sourceObject: 'Case',
            targetObject: 'CaseHistory',
            relationshipName: 'Histories',
            type: 'lookup',
          },
        ],
      );
      vi.mocked(deps.describeFields).mockImplementation(async (_o, name) => {
        if (name === 'Case') {
          return [{ name: 'Id', queryable: true, createable: false, isReference: false }];
        }
        return [
          { name: 'Id', queryable: true, createable: false, isReference: false },
          {
            name: 'CaseId',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['Case'],
          },
        ];
      });
      vi.mocked(deps.queryRecords).mockImplementation(async (_o, soql) => {
        if (soql.includes('FROM Case ')) return [{ Id: ROOT_ID }];
        if (soql.includes('FROM CaseHistory')) return [];
        return [];
      });

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        dryRun: true,
      });

      const historyCall = vi
        .mocked(deps.queryRecords)
        .mock.calls.find((c) => c[1].includes('FROM CaseHistory'));
      expect(historyCall).toBeDefined();
      expect(historyCall![1]).toContain(`CaseId IN ('${ROOT_ID}')`);
    });
  });

  describe('rows the run finds in the target instead of writing them', () => {
    it('counts reference data matched by name as linked, not created', async () => {
      const SOURCE_HOURS = '01m000000000001SRC';
      const TARGET_HOURS = '01m000000000001AAA';
      vi.mocked(deps.queryRecords).mockImplementation(async (orgId) =>
        orgId === 'tgt'
          ? [{ Id: TARGET_HOURS, Name: 'Default' }]
          : [{ Id: SOURCE_HOURS, Name: 'Default' }],
      );

      const summary = await executor.execute(
        makeGraph([makeNode('BusinessHours')]),
        'src',
        'tgt',
        onProgress,
      );

      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(summary.successCount).toBe(0);
      expect(summary.linkedCount).toBe(1);
      expect(summary.remapTable).toEqual({ [SOURCE_HOURS]: TARGET_HOURS });
      expect(summary.existingSourceIds).toEqual([SOURCE_HOURS]);
      expect(summary.createdByObject).toEqual([]);
    });

    it('finds reference data by name in a dry run too, as linked and not to be inserted', async () => {
      const SOURCE_HOURS = '01m000000000001SRC';
      const TARGET_HOURS = '01m000000000001AAA';
      vi.mocked(deps.queryRecords).mockImplementation(async (orgId) =>
        orgId === 'tgt'
          ? [{ Id: TARGET_HOURS, Name: 'Default' }]
          : [{ Id: SOURCE_HOURS, Name: 'Default' }],
      );

      const summary = await executor.execute(
        makeGraph([makeNode('BusinessHours')]),
        'src',
        'tgt',
        onProgress,
        { dryRun: true },
      );

      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(summary.wouldInsertCount ?? 0).toBe(0);
      expect(summary.linkedCount).toBe(1);
    });

    it('counts the reference data it read among the rows of the clone, found by name or not', async () => {
      vi.mocked(deps.queryRecords).mockImplementation(async (orgId) =>
        orgId === 'tgt'
          ? [{ Id: '01m000000000001AAA', Name: 'Default' }]
          : [
              { Id: '01m000000000001SRC', Name: 'Default' },
              { Id: '01m000000000002SRC', Name: 'Weekend' },
            ],
      );

      const summary = await executor.execute(
        makeGraph([makeNode('BusinessHours', { recordCount: 40 })]),
        'src',
        'tgt',
        onProgress,
      );

      expect(summary.readByObject).toEqual([{ objectApiName: 'BusinessHours', read: 2 }]);
      expect(summary.linkedCount).toBe(1);
    });

    it('says of the reference data the target holds no match for that it is reference data, counted as no failure', async () => {
      // Its report counted rows as the reports of rows held back do, and the
      // run counts those as failed: the audit trail could not tell them apart.
      vi.mocked(deps.queryRecords).mockImplementation(async (orgId) =>
        orgId === 'tgt'
          ? [{ Id: '01m000000000001AAA', Name: 'Default' }]
          : [
              { Id: '01m000000000001SRC', Name: 'Default' },
              { Id: '01m000000000002SRC', Name: 'Weekend' },
            ],
      );

      const summary = await executor.execute(
        makeGraph([makeNode('BusinessHours', { recordCount: 40 })]),
        'src',
        'tgt',
        onProgress,
      );

      expect(summary.errors).toEqual([
        {
          objectApiName: 'BusinessHours',
          stage: 'scope',
          failedCount: 1,
          attemptedCount: 2,
          referenceData: true,
          samples: [
            {
              recordSummary: 'Id=01m000000000002SRC matchValue=Weekend',
              // Named, with what links the records that point at it.
              messages: [
                'No BusinessHours of the target org is named "Weekend": the records that point at it are not linked to one. Create a BusinessHours of that name in the target’s Setup, or rename one of the target’s to it, then run again.',
              ],
            },
          ],
        },
      ]);
      expect(summary.failedCount).toBe(0);
    });

    it('names every row of reference data the target holds no match for, past the three it details', async () => {
      const names = ['Weekend', 'Night', 'Holiday', 'Support', 'Field'];
      vi.mocked(deps.queryRecords).mockImplementation(async (orgId) =>
        orgId === 'tgt' ? [] : names.map((Name, i) => ({ Id: `01m00000000000${i}SRC`, Name })),
      );

      const summary = await executor.execute(
        makeGraph([makeNode('OperatingHours', { recordCount: 5 })]),
        'src',
        'tgt',
        onProgress,
      );

      const samples = summary.errors.find((e) => e.objectApiName === 'OperatingHours')?.samples;
      expect(samples).toHaveLength(4);
      expect(samples?.[3]).toEqual({
        recordSummary: '2 more',
        messages: ['No OperatingHours of the target org is named "Support" or "Field" either.'],
      });
    });

    it('says a row of reference data with no name to find it by as such', async () => {
      vi.mocked(deps.queryRecords).mockImplementation(async (orgId) =>
        orgId === 'tgt' ? [] : [{ Id: '01m000000000009SRC', Name: null }],
      );

      const summary = await executor.execute(
        makeGraph([makeNode('BusinessHours', { recordCount: 1 })]),
        'src',
        'tgt',
        onProgress,
      );

      expect(summary.errors[0].samples).toEqual([
        {
          recordSummary: 'Id=01m000000000009SRC matchValue=null',
          messages: [
            'This BusinessHours has no name to find it by in the target org: the records that point at it are not linked to one.',
          ],
        },
      ]);
    });

    it('names the standard price book among the records the target already held', async () => {
      const SOURCE_BOOK = '01s000000000001SRC';
      const TARGET_BOOK = '01s000000000001AAA';
      vi.mocked(deps.queryRecords).mockImplementation(async (orgId, soql) => {
        if (soql !== STANDARD_PRICEBOOK_SOQL) return [];
        return [{ Id: orgId === 'tgt' ? TARGET_BOOK : SOURCE_BOOK }];
      });

      const summary = await executor.execute(
        makeGraph([makeNode('PricebookEntry')]),
        'src',
        'tgt',
        onProgress,
      );

      expect(summary.remapTable).toEqual({ [SOURCE_BOOK]: TARGET_BOOK });
      expect(summary.existingSourceIds).toEqual([SOURCE_BOOK]);
      expect(summary.createdByObject).toEqual([]);
    });
  });

  describe('target createable check', () => {
    type CreatableCheck = NonNullable<ForgeExecutorDeps['isObjectCreatable']>;

    it('asks the target about every included object before the first insert', async () => {
      const events: string[] = [];
      let release: (creatable: boolean) => void = () => undefined;
      const answer = new Promise<boolean>((resolve) => {
        release = resolve;
      });
      deps.isObjectCreatable = vi.fn<CreatableCheck>(async (_orgId, objectName) => {
        events.push(`check:${objectName}`);
        return answer;
      });
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objectName, records) => {
        events.push(`insert:${objectName}`);
        return records.map((_r, i) => ({
          id: `001NEW${objectName}${i}`,
          success: true,
          errors: [],
        }));
      });
      executor = new ForgeExecutor(deps);
      const graph = makeGraph([makeNode('Account'), makeNode('Contact'), makeNode('Case')]);

      const run = executor.execute(graph, 'src', 'tgt', onProgress);
      // Every check is in flight while the first answer is still pending;
      // awaited inside the node loop, only one would have been made.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(deps.isObjectCreatable).toHaveBeenCalledTimes(3);

      release(true);
      const summary = await run;

      const firstInsert = events.findIndex((e) => e.startsWith('insert:'));
      expect(firstInsert).toBeGreaterThan(-1);
      expect(events.slice(0, firstInsert).sort()).toEqual([
        'check:Account',
        'check:Case',
        'check:Contact',
      ]);
      expect(summary.successCount).toBe(6);
    });

    it('reports a check that failed and skips an object the target refuses', async () => {
      deps.isObjectCreatable = vi.fn<CreatableCheck>(async (_orgId, objectName) => {
        if (objectName === 'Contact') throw new Error('describe blocked');
        return objectName !== 'Case';
      });
      executor = new ForgeExecutor(deps);
      const graph = makeGraph([makeNode('Account'), makeNode('Contact'), makeNode('Case')]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.errors).toContainEqual(
        expect.objectContaining({
          objectApiName: 'Contact',
          samples: [
            {
              recordSummary: '(target describe failed)',
              messages: ['isObjectCreatable check failed: describe blocked'],
            },
          ],
        }),
      );
      expect(summary.errors).toContainEqual(
        expect.objectContaining({
          objectApiName: 'Case',
          samples: [
            {
              recordSummary: '(node-level skip)',
              messages: ['Object is not createable on target org'],
            },
          ],
        }),
      );
      // A failed check does not decide for the object: it is still attempted.
      const inserted = vi.mocked(deps.insertRecords).mock.calls.map((c) => c[1]);
      expect(inserted.sort()).toEqual(['Account', 'Contact']);
      expect(summary.skippedCount).toBe(1);
      // One row of the refused object says the run holds some: no more is read.
      expect(deps.queryRecords).toHaveBeenCalledWith('src', 'SELECT Id, Name FROM Case LIMIT 2');
    });

    /** What jsforce rejects a describe of an object the org does not have with. */
    const notFound = (): Error =>
      Object.assign(new Error('The requested resource does not exist'), {
        name: 'NOT_FOUND',
        errorCode: 'NOT_FOUND',
      });

    it('skips an object the target does not have once, unread, as an object skipped whole', async () => {
      // Run between two sandboxes, a custom object the target lacked was said
      // twice, by this check and by its write's describe, both times as a
      // describe that failed, and read under the source's schema all the same.
      deps.isObjectCreatable = vi.fn<CreatableCheck>(async (_orgId, objectName) => {
        if (objectName === 'Brochure__c') throw notFound();
        return true;
      });
      executor = new ForgeExecutor(deps);
      const graph = makeGraph([makeNode('Account'), makeNode('Brochure__c')]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.errors).toEqual([
        {
          objectApiName: 'Brochure__c',
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          skipped: true,
          samples: [
            {
              recordSummary: '(node-level skip)',
              messages: [
                'Object is not in the target org, or the user the run writes as cannot see it: ' +
                  'none of its records can be written there',
              ],
            },
          ],
        },
      ]);
      expect(progressEvents).toContainEqual(
        expect.objectContaining({
          objectName: 'Brochure__c',
          status: 'skipped',
          message: 'Skipped Brochure__c (not in the target org)',
        }),
      );
      expect(summary.skippedCount).toBe(1);
      expect(
        vi.mocked(deps.queryRecords).mock.calls.some(([, soql]) => soql.includes('Brochure__c')),
      ).toBe(false);
      // Nor asked of the target again, for a write that never comes.
      expect(
        vi
          .mocked(deps.describeFields)
          .mock.calls.some(([org, object]) => org === 'tgt' && object === 'Brochure__c'),
      ).toBe(false);
      expect(vi.mocked(deps.insertRecords).mock.calls.map((c) => c[1])).toEqual(['Account']);
      // Skipped whole, it makes the run partial, not failed.
      expect(finishedRunStatus(summary)).toBe('partial');
    });

    it('lets nothing wait in a record-scoped run for an object the target does not have', async () => {
      // A note cannot be written without its brochure; the brochure's turn
      // comes after the note's, and the target has no brochure at all.
      const ACCOUNT = '001000000000001AAA';
      deps.isObjectCreatable = vi.fn<CreatableCheck>(async (_orgId, objectName) => {
        if (objectName === 'Brochure__c') throw notFound();
        return true;
      });
      const idField: FieldInfo = {
        name: 'Id',
        queryable: true,
        createable: false,
        isReference: false,
      };
      const fields: Record<string, FieldInfo[]> = {
        Account: [idField, { ...idField, name: 'Name', createable: true }],
        Note__c: [
          idField,
          { ...idField, name: 'Name', createable: true },
          {
            name: 'Account__c',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['Account'],
            nillable: true,
          },
          {
            name: 'Brochure__c',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['Brochure__c'],
            nillable: false,
          },
        ],
        Brochure__c: [idField, { ...idField, name: 'Name', createable: true }],
      };
      deps.describeFields = vi.fn(async (_org: string, object: string) => fields[object] ?? []);
      deps.queryRecords = vi.fn(async (_org: string, soql: string) =>
        selectRows(
          {
            Account: [{ Id: ACCOUNT, Name: 'Acme' }],
            Note__c: [
              {
                Id: 'a0N000000000001AAA',
                Name: 'Spring',
                Account__c: ACCOUNT,
                Brochure__c: 'a0B000000000001AAA',
              },
            ],
          },
          soql,
        ),
      );
      executor = new ForgeExecutor(deps);
      const graph = makeGraph(
        [makeNode('Account'), makeNode('Note__c'), makeNode('Brochure__c')],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Note__c',
            relationshipName: 'Notes',
            type: 'lookup',
          },
          {
            sourceObject: 'Brochure__c',
            targetObject: 'Note__c',
            relationshipName: 'Notes',
            type: 'lookup',
            required: true,
          },
          {
            sourceObject: 'Note__c',
            targetObject: 'Brochure__c',
            relationshipName: 'First_Note__c',
            type: 'lookup',
          },
        ],
      );

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ACCOUNT,
        rootObjectApiName: 'Account',
      });

      const read = vi.mocked(deps.queryRecords).mock.calls.map(([, soql]) => soql);
      expect(read.some((soql) => soql.includes('FROM Brochure__c'))).toBe(false);
      expect(read.some((soql) => soql.includes('FROM Note__c'))).toBe(true);
      expect(summary.readByObject.find((r) => r.objectApiName === 'Note__c')?.read).toBe(1);
      expect(summary.errors.map((e) => [e.objectApiName, e.skipped])).toEqual([
        ['Brochure__c', true],
      ]);
    });

    describe('in a record-scoped run', () => {
      const ACCOUNT = '001000000000001AAA';
      const FIRST_CASE = '500000000000001AAA';
      const SECOND_CASE = '500000000000002AAA';
      const idField: FieldInfo = {
        name: 'Id',
        queryable: true,
        createable: false,
        isReference: false,
      };
      const name: FieldInfo = {
        name: 'Name',
        queryable: true,
        createable: true,
        isReference: false,
      };
      const subject: FieldInfo = { ...name, name: 'Subject' };
      const body: FieldInfo = { ...name, name: 'CommentBody' };
      const lookup = (field: string, target: string): FieldInfo => ({
        name: field,
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: [target],
        nillable: true,
      });
      const FIELDS: Record<string, FieldInfo[]> = {
        Account: [idField, name],
        Case: [idField, subject, lookup('AccountId', 'Account')],
        CaseComment: [idField, body, lookup('ParentId', 'Case')],
      };
      /** An account, the cases under it and a comment under the first case. */
      const GRAPH = makeGraph(
        [makeNode('Account'), makeNode('Case'), makeNode('CaseComment')],
        [
          {
            sourceObject: 'Account',
            targetObject: 'Case',
            relationshipName: 'Cases',
            type: 'lookup',
          },
          {
            sourceObject: 'Case',
            targetObject: 'CaseComment',
            relationshipName: 'CaseComments',
            type: 'lookup',
          },
        ],
      );

      /** Skipped whole, so the audit trail names it; one row was read to know, so it counts none. */
      const NOT_CREATEABLE = {
        objectApiName: 'Case',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        skipped: true,
        samples: [
          {
            recordSummary: '(node-level skip)',
            messages: ['Object is not createable on target org'],
          },
        ],
      };

      /**
       * A clone of the account from a source holding `cases`, and a comment
       * under the first, into a target that refuses cases. `fails` makes the
       * source's read or describe of cases fail; `dryRun` writes nothing.
       */
      async function cloneRefusingCases(
        cases: FakeRow[],
        fails?: 'read' | 'describe',
        dryRun = false,
      ) {
        const tables: Record<string, FakeRow[]> = {
          Account: [{ Id: ACCOUNT, Name: 'Root' }],
          Case: cases,
          CaseComment: [{ Id: '00a000000000001AAA', CommentBody: 'Note', ParentId: FIRST_CASE }],
        };
        deps.describeFields = vi.fn<ForgeExecutorDeps['describeFields']>(
          async (_orgId, objectName) => {
            if (fails === 'describe' && objectName === 'Case') {
              throw new Error('INVALID_TYPE: sObject type Case is not supported.');
            }
            return FIELDS[objectName] ?? [idField];
          },
        );
        deps.queryRecords = vi.fn<ForgeExecutorDeps['queryRecords']>(async (orgId, soql) => {
          if (orgId !== 'src') return [];
          if (fails === 'read' && soql.includes('FROM Case ')) {
            throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
          }
          return selectRows(tables, soql);
        });
        deps.insertRecords = vi.fn<ForgeExecutorDeps['insertRecords']>(
          async (_orgId, objectName, records) =>
            records.map((_record, i) => ({
              id: `${objectName}:${String(i)}`,
              success: true,
              errors: [],
            })),
        );
        deps.isObjectCreatable = vi.fn<CreatableCheck>(
          async (_orgId, objectName) => objectName !== 'Case',
        );
        const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', onProgress, {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
          dryRun,
        });
        const reads = vi
          .mocked(deps.queryRecords)
          .mock.calls.filter(([orgId]) => orgId === 'src')
          .map(([, soql]) => soql);
        const inserted = vi
          .mocked(deps.insertRecords)
          .mock.calls.map(([, objectName]) => objectName);
        return { summary, reads, inserted };
      }

      it('skips without an error an object the target refuses when the clone holds none of its records', async () => {
        const { summary, inserted } = await cloneRefusingCases([]);

        expect(summary.errors).toEqual([]);
        expect(progressEvents).toContainEqual({
          objectName: 'Case',
          status: 'skipped',
          progress: 100,
          message:
            'Skipped Case (target org rejects inserts on this entity; ' +
            'the clone holds none of its records)',
        });
        expect(inserted).toEqual(['Account']);
      });

      it('reports an object the target refuses when the clone holds records of it, from one row and nothing under it', async () => {
        const { summary, reads, inserted } = await cloneRefusingCases([
          { Id: FIRST_CASE, Subject: 'First', AccountId: ACCOUNT },
          { Id: SECOND_CASE, Subject: 'Second', AccountId: ACCOUNT },
        ]);

        expect(summary.errors).toEqual([NOT_CREATEABLE]);
        expect(reads.filter((soql) => soql.includes('FROM Case '))).toEqual([
          `SELECT Id, Subject, AccountId FROM Case WHERE AccountId IN ('${ACCOUNT}') LIMIT 2`,
        ]);
        // Never written, the cases bring nothing under them into the clone:
        // the comment is not read, as when the object was not read at all.
        expect(reads.some((soql) => soql.includes('FROM CaseComment'))).toBe(false);
        expect(inserted).toEqual(['Account']);
      });

      it('says in a dry run what a real run would refuse, and counts none of it as to be inserted', async () => {
        const cases = [
          { Id: FIRST_CASE, Subject: 'First', AccountId: ACCOUNT },
          { Id: SECOND_CASE, Subject: 'Second', AccountId: ACCOUNT },
        ];
        const real = await cloneRefusingCases(cases);
        progressEvents = [];
        const dry = await cloneRefusingCases(cases, undefined, true);

        expect(dry.summary.errors).toEqual([NOT_CREATEABLE]);
        expect(dry.summary.errors).toEqual(real.summary.errors);
        expect(dry.summary.skippedCount).toBe(real.summary.skippedCount);
        // The account alone, as the real run wrote it alone: listed as well,
        // the cases and the comment under them were three records "to be
        // inserted" that a real run never writes.
        expect(real.summary.successCount).toBe(1);
        expect(dry.summary.wouldInsertCount).toBe(1);
        expect(progressEvents.some((e) => e.message.startsWith('[dry-run] Case'))).toBe(false);
        expect(dry.reads.filter((soql) => soql.includes('FROM Case '))).toEqual([
          `SELECT Id, Subject, AccountId FROM Case WHERE AccountId IN ('${ACCOUNT}') LIMIT 2`,
        ]);
        expect(dry.reads.some((soql) => soql.includes('FROM CaseComment'))).toBe(false);
        expect(dry.inserted).toEqual([]);
      });

      it.each(['read', 'describe'] as const)(
        'reports an object the target refuses, failing none of its records, when its %s fails',
        async (fails) => {
          const { summary } = await cloneRefusingCases(
            [{ Id: FIRST_CASE, Subject: 'First', AccountId: ACCOUNT }],
            fails,
          );

          // Whether the clone holds a record of it is unknown: it is reported
          // as when it does, and none of its records is counted as failed.
          expect(summary.errors).toEqual([NOT_CREATEABLE]);
          expect(summary.failedCount).toBe(0);
          expect(summary.successCount).toBe(1);
        },
      );
    });

    it('keeps the describes it starts under the connection-pool cap', async () => {
      const names = ['Account', 'Contact', 'Case', 'Lead', 'Opportunity', 'Task', 'Event', 'Asset'];
      const asked: string[] = [];
      let inFlight = 0;
      let peak = 0;
      deps.isObjectCreatable = vi.fn<CreatableCheck>(async (_orgId, objectName) => {
        asked.push(objectName);
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 0));
        inFlight--;
        return true;
      });
      executor = new ForgeExecutor(deps);

      await executor.execute(
        makeGraph(names.map((name) => makeNode(name))),
        'src',
        'tgt',
        onProgress,
      );

      expect([...asked].sort()).toEqual([...names].sort());
      // All eight start before the loop, but never all at once: jsforce's
      // connection pool and the org's per-IP cap would drop the surplus.
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(6);
    });

    it('stops asking once the run is aborted', async () => {
      const names = ['Account', 'Contact', 'Case', 'Lead', 'Opportunity', 'Task', 'Event', 'Asset'];
      deps.isObjectCreatable = vi.fn<CreatableCheck>(async (_orgId, _objectName) => {
        executor.abort();
        return true;
      });
      executor = new ForgeExecutor(deps);

      await expect(
        executor.execute(makeGraph(names.map((name) => makeNode(name))), 'src', 'tgt', onProgress),
      ).rejects.toThrow(ForgeAbortedError);

      // The wave in flight finishes, the next one is never started: without
      // the guard the user waited for every describe of a graph that will not
      // be executed.
      expect(vi.mocked(deps.isObjectCreatable).mock.calls.length).toBeLessThan(names.length);
      expect(deps.insertRecords).not.toHaveBeenCalled();
    });

    it('asks on a dry run as on a real run, and nothing about an excluded object', async () => {
      const check = vi.fn<CreatableCheck>().mockResolvedValue(true);
      deps.isObjectCreatable = check;
      executor = new ForgeExecutor(deps);

      await executor.execute(makeGraph([makeNode('Account')]), 'src', 'tgt', onProgress, {
        dryRun: true,
      });
      expect(check.mock.calls).toEqual([['tgt', 'Account']]);

      check.mockClear();
      await executor.execute(
        makeGraph([makeNode('Account'), makeNode('Contact', { included: false })]),
        'src',
        'tgt',
        onProgress,
      );
      expect(check.mock.calls).toEqual([['tgt', 'Account']]);
    });

    it.each([
      ['a run', false],
      ['a dry run', true],
    ] as const)(
      '%s matches reference data by name in a target that refuses to insert it',
      async (_run, dryRun) => {
        const SOURCE_HOURS = '01m000000000001SRC';
        const TARGET_HOURS = '01m000000000001AAA';
        vi.mocked(deps.queryRecords).mockImplementation(async (orgId) =>
          orgId === 'tgt'
            ? [{ Id: TARGET_HOURS, Name: 'Default' }]
            : [{ Id: SOURCE_HOURS, Name: 'Default' }],
        );
        deps.isObjectCreatable = vi.fn<CreatableCheck>().mockResolvedValue(false);
        executor = new ForgeExecutor(deps);

        const summary = await executor.execute(
          makeGraph([makeNode('BusinessHours')]),
          'src',
          'tgt',
          onProgress,
          { dryRun },
        );

        // Matching writes nothing: the refusal is no reason to leave the rows
        // unmatched, and the records pointing at them without their hours.
        expect(summary.errors).toEqual([]);
        expect(summary.skippedCount).toBe(0);
        expect(summary.linkedCount).toBe(1);
        expect(summary.remapTable).toEqual({ [SOURCE_HOURS]: TARGET_HOURS });
        expect(deps.insertRecords).not.toHaveBeenCalled();
      },
    );
  });

  describe('records the target already holds', () => {
    /** Fake ids: two source Accounts, the Accounts the target holds, and a Contact. */
    const ACCOUNT_SRC_1 = '001Fk00000ZzYxWIAV';
    const ACCOUNT_SRC_2 = '001Fk00000QrStUIAV';
    const EXISTING_15 = '001Fk00000AbCdE';
    const EXISTING_18 = '001Fk00000AbCdEIAV';
    const CONTACT_SRC = '003Fk00000MnOpQIAV';

    const accountToContact: ForgeGraphEdge = {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    };

    /** Account has a unique external key; Contact looks it up through AccountId. */
    function describeAccountAndContact(): void {
      vi.mocked(deps.describeFields).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Account'
          ? [
              { name: 'Id', queryable: true, createable: false, isReference: false },
              { name: 'Name', queryable: true, createable: true, isReference: false },
            ]
          : [
              { name: 'Id', queryable: true, createable: false, isReference: false },
              { name: 'LastName', queryable: true, createable: true, isReference: false },
              {
                name: 'AccountId',
                queryable: true,
                createable: true,
                isReference: true,
                referenceTo: ['Account'],
              },
            ],
      );
      deps.describeObject = vi.fn(async (_orgId: string, objectName: string) => ({
        keyPrefix: objectName === 'Account' ? '001' : '003',
        recordTypes: [],
      }));
      executor = new ForgeExecutor(deps);
    }

    /** The Accounts are refused with `accountErrors`; the Contacts are created. */
    function refuseAccounts(accountErrors: string[]): void {
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objectName, records) =>
        records.map((_, i) =>
          objectName === 'Account'
            ? { id: '', success: false, errors: accountErrors }
            : { id: `003Fk0000000${i}NEW`, success: true, errors: [] },
        ),
      );
    }

    it('links the children of a parent the target refused as a duplicate to the record it named', async () => {
      describeAccountAndContact();
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, soql) =>
        soql.includes('FROM Account')
          ? [{ Id: ACCOUNT_SRC_1, Name: 'Acme' }]
          : [{ Id: CONTACT_SRC, LastName: 'Doe', AccountId: ACCOUNT_SRC_1 }],
      );
      refuseAccounts([
        `DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: ${EXISTING_15}`,
      ]);
      const graph = makeGraph(
        [makeNode('Account', { recordCount: 1 }), makeNode('Contact', { recordCount: 1 })],
        [accountToContact],
      );

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      const contactPayload = vi
        .mocked(deps.insertRecords)
        .mock.calls.find((c) => c[1] === 'Contact')?.[2];
      expect(contactPayload).toEqual([{ LastName: 'Doe', AccountId: EXISTING_18 }]);
      expect(summary).toMatchObject({
        successCount: 1,
        linkedCount: 1,
        failedCount: 0,
        existingRecords: [{ objectApiName: 'Account', linked: 1, unidentified: 0 }],
        existingSourceIds: [ACCOUNT_SRC_1],
      });
      expect(summary.remapTable[ACCOUNT_SRC_1]).toBe(EXISTING_18);
      expect(summary.errors).toEqual([]);
      const accountDone = progressEvents.filter((e) => e.objectName === 'Account').pop();
      expect(accountDone?.status).toBe('done');
      expect(accountDone?.message).toContain('1 linked to records already in the target');
    });

    it('counts its remap table per object, the linked row apart from the created one', async () => {
      // The table's ids cannot say which object a row belongs to; the run's
      // lineage is drawn from these counts.
      describeAccountAndContact();
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, soql) =>
        soql.includes('FROM Account')
          ? [{ Id: ACCOUNT_SRC_1, Name: 'Acme' }]
          : [{ Id: CONTACT_SRC, LastName: 'Doe', AccountId: ACCOUNT_SRC_1 }],
      );
      refuseAccounts([
        `DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: ${EXISTING_15}`,
      ]);
      const graph = makeGraph(
        [makeNode('Account', { recordCount: 1 }), makeNode('Contact', { recordCount: 1 })],
        [accountToContact],
      );

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary.remapByObject).toEqual([
        { objectApiName: 'Account', created: 0, linked: 1 },
        { objectApiName: 'Contact', created: 1, linked: 0 },
      ]);
      // What removing the run's records may take: the contact, never the
      // account the target already held.
      expect(summary.createdByObject).toEqual([
        { objectApiName: 'Contact', sourceIds: [CONTACT_SRC] },
      ]);
    });

    it('keeps the lookup of a record-scoped child instead of blanking it', async () => {
      // Scoped runs nullify a lookup whose parent has no target id. Before the
      // refusal was read, a parent the target already held had none.
      describeAccountAndContact();
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, soql) =>
        soql.includes('FROM Account')
          ? [{ Id: ACCOUNT_SRC_1, Name: 'Acme' }]
          : [{ Id: CONTACT_SRC, LastName: 'Doe', AccountId: ACCOUNT_SRC_1 }],
      );
      refuseAccounts([
        `DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: ${EXISTING_15}`,
      ]);
      const graph = makeGraph(
        [makeNode('Account', { recordCount: 1 }), makeNode('Contact', { recordCount: 1 })],
        [accountToContact],
      );

      await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ACCOUNT_SRC_1,
        rootObjectApiName: 'Account',
      });

      const contactPayload = vi
        .mocked(deps.insertRecords)
        .mock.calls.find((c) => c[1] === 'Contact')?.[2];
      expect(contactPayload?.[0].AccountId).toBe(EXISTING_18);
    });

    it('says which duplicates it could not identify, and still writes their children without the link', async () => {
      describeAccountAndContact();
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, soql) =>
        soql.includes('FROM Account')
          ? [
              { Id: ACCOUNT_SRC_1, Name: 'Acme' },
              { Id: ACCOUNT_SRC_2, Name: 'Globex' },
            ]
          : [{ Id: CONTACT_SRC, LastName: 'Doe', AccountId: ACCOUNT_SRC_1 }],
      );
      refuseAccounts([
        'DUPLICATE_VALUE: duplicate value found: <unknown> duplicates value on record with id: <unknown>',
      ]);
      const graph = makeGraph(
        [makeNode('Account', { recordCount: 2 }), makeNode('Contact', { recordCount: 1 })],
        [accountToContact],
      );

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress);

      expect(summary).toMatchObject({
        linkedCount: 0,
        failedCount: 2,
        skippedCount: 0,
        existingRecords: [{ objectApiName: 'Account', linked: 0, unidentified: 2 }],
        existingSourceIds: [],
      });
      const accountDone = progressEvents.filter((e) => e.objectName === 'Account').pop();
      expect(accountDone?.message).toContain('their children lose the link');
      expect(vi.mocked(deps.insertRecords).mock.calls.some((c) => c[1] === 'Contact')).toBe(true);
    });

    it('does not link to a record of another object', async () => {
      describeAccountAndContact();
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, soql) =>
        soql.includes('FROM Account') ? [{ Id: ACCOUNT_SRC_1, Name: 'Acme' }] : [],
      );
      refuseAccounts([
        'DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: 003Fk00000MnOpQ',
      ]);

      const summary = await executor.execute(
        makeGraph([makeNode('Account', { recordCount: 1 })]),
        'src',
        'tgt',
        onProgress,
      );

      expect(summary.remapTable).toEqual({});
      expect(summary.existingRecords).toEqual([
        { objectApiName: 'Account', linked: 0, unidentified: 1 },
      ]);
    });

    it('links an orphan parent the target already holds rather than losing the child', async () => {
      const PARENT_SRC = '001Fk00000ZzYxWIAV';
      vi.mocked(deps.describeFields).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Account'
          ? [
              { name: 'Id', queryable: true, createable: false, isReference: false },
              { name: 'Name', queryable: true, createable: true, isReference: false },
            ]
          : [
              { name: 'Id', queryable: true, createable: false, isReference: false },
              { name: 'Name', queryable: true, createable: true, isReference: false },
              {
                name: 'AccountId',
                queryable: true,
                createable: true,
                isReference: true,
                referenceTo: ['Account'],
                nillable: false,
              },
            ],
      );
      deps.describeObject = vi.fn(async () => ({ keyPrefix: '001', recordTypes: [] }));
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, soql) =>
        soql.includes('FROM Account')
          ? [{ Id: PARENT_SRC, Name: 'Acme' }]
          : [{ Id: '02iFk00000AsSeTIAV', Name: 'Pump', AccountId: PARENT_SRC }],
      );
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, objectName, records) =>
        records.map(() =>
          objectName === 'Account'
            ? {
                id: '',
                success: false,
                errors: [
                  `DUPLICATE_VALUE: duplicate value found: Name duplicates value on record with id: ${EXISTING_15}`,
                ],
              }
            : { id: '02iFk00000NeWaSIAV', success: true, errors: [] },
        ),
      );
      executor = new ForgeExecutor(deps);

      const summary = await executor.execute(
        makeGraph([makeNode('Asset', { recordCount: 1 })]),
        'src',
        'tgt',
        onProgress,
        { expandOrphanParents: true },
      );

      const assetPayload = vi
        .mocked(deps.insertRecords)
        .mock.calls.find((c) => c[1] === 'Asset')?.[2];
      expect(assetPayload?.[0].AccountId).toBe(EXISTING_18);
      expect(summary.existingSourceIds).toEqual([PARENT_SRC]);
    });
  });

  describe('record type availability', () => {
    const ROOT_ID = '500Fk00000CaSeAIAV';
    const SOURCE_RT = '012Fk00000RtGhIIAV';
    const PARTNER_RT = '012Fk00000RtDeFIAV';
    const CUSTOMER_RT = '012Fk00000RtAbCIAV';

    /** The target's Case record types, as the running user sees them. */
    const CASE_RECORD_TYPES = [
      {
        recordTypeId: CUSTOMER_RT,
        developerName: 'Customer_Case',
        name: 'Customer Case',
        available: true,
        active: true,
        master: false,
        defaultRecordTypeMapping: true,
      },
      {
        recordTypeId: PARTNER_RT,
        developerName: 'Partner_Case',
        name: 'Partner Case',
        available: false,
        active: true,
        master: false,
        defaultRecordTypeMapping: false,
      },
    ];

    const caseToComment: ForgeGraphEdge = {
      sourceObject: 'Case',
      targetObject: 'CaseComment',
      relationshipName: 'CaseComments',
      type: 'master-detail',
    };

    function describeCaseWithRecordTypes(): void {
      vi.mocked(deps.describeFields).mockImplementation(async (_orgId, objectName) =>
        objectName === 'Case'
          ? [
              { name: 'Id', queryable: true, createable: false, isReference: false },
              { name: 'Subject', queryable: true, createable: true, isReference: false },
              {
                name: 'RecordTypeId',
                queryable: true,
                createable: true,
                isReference: true,
                referenceTo: ['RecordType'],
              },
            ]
          : [
              { name: 'Id', queryable: true, createable: false, isReference: false },
              {
                name: 'ParentId',
                queryable: true,
                createable: true,
                isReference: true,
                referenceTo: ['Case'],
              },
            ],
      );
      vi.mocked(deps.queryRecords).mockImplementation(async (_orgId, soql) =>
        soql.includes('FROM Case ')
          ? [
              { Id: ROOT_ID, Subject: 'A', RecordTypeId: SOURCE_RT },
              { Id: '500Fk00000CaSeBIAV', Subject: 'B', RecordTypeId: SOURCE_RT },
            ]
          : [{ Id: '00aFk00000CoMmTIAV', ParentId: ROOT_ID }],
      );
      deps.describeObject = vi.fn(async (_orgId: string, objectName: string) => ({
        keyPrefix: objectName === 'Case' ? '500' : '00a',
        recordTypes: objectName === 'Case' ? CASE_RECORD_TYPES : [],
      }));
      executor = new ForgeExecutor(deps);
    }

    it('holds back an object whose mapped record type the running user cannot use, before writing any of it', async () => {
      describeCaseWithRecordTypes();
      const graph = makeGraph([makeNode('Case'), makeNode('CaseComment')], [caseToComment]);

      const summary = await executor.execute(graph, 'src', 'tgt', onProgress, {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        recordTypeMappings: [
          { sourceId: SOURCE_RT, targetId: PARTNER_RT, developerName: 'Partner_Case' },
        ],
      });

      expect(deps.insertRecords).not.toHaveBeenCalled();
      expect(summary.errors).toContainEqual({
        objectApiName: 'Case',
        stage: 'scope',
        failedCount: 2,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'RecordType=Partner_Case (2 records)',
            messages: [
              'RECORD_TYPE_UNAVAILABLE: 2 Case records use record type Partner_Case (Partner Case), ' +
                'which the running user cannot use in the target org. Give the running user access ' +
                'to record type Partner_Case on Case, or map it to one they have.',
            ],
          },
        ],
      });
      // The two cases held back, and the comment read under them, skipped.
      expect(summary.failedCount).toBe(3);
      const caseEnd = progressEvents.filter((e) => e.objectName === 'Case').pop();
      expect(caseEnd?.status).toBe('error');
      expect(caseEnd?.message).toContain('Held back Case');
      expect(
        progressEvents.find((e) => e.objectName === 'CaseComment' && e.status === 'skipped')
          ?.message,
      ).toContain('parent failed');
    });

    // Run for real, the line of a quote object held back for its record types
    // began "4 Quote records use record type …" while 26 quotes were held
    // back: it said why, each record type counting its own, and not how many.
    describe('the line of an object held back for its record types', () => {
      const LEGACY_SOURCE_RT = '012Fk00000RtJkLIAV';
      const CUSTOMER_SOURCE_RT = '012Fk00000RtMnOIAV';
      const LEGACY_RT = '012Fk00000RtPqRIAV';
      const REGION = 'a0RFk00000ReGiOIAV';
      const LEGACY_REASON =
        '1 Case record uses record type Legacy_Case (Legacy Case), which is inactive in the ' +
        'target org. Activate record type Legacy_Case on Case in the target org, or map it to an ' +
        'active one the running user has.';
      const PARTNER_REASON =
        '2 Case records use record type Partner_Case (Partner Case), which the running user ' +
        'cannot use in the target org. Give the running user access to record type Partner_Case ' +
        'on Case, or map it to one they have.';
      const SKIPS = ' Objects that cannot be written without it will be skipped.';
      const scoped = {
        rootRecordId: ROOT_ID,
        rootObjectApiName: 'Case',
        recordTypeMappings: [
          { sourceId: SOURCE_RT, targetId: PARTNER_RT, developerName: 'Partner_Case' },
          { sourceId: LEGACY_SOURCE_RT, targetId: LEGACY_RT, developerName: 'Legacy_Case' },
          { sourceId: CUSTOMER_SOURCE_RT, targetId: CUSTOMER_RT, developerName: 'Customer_Case' },
        ],
      };

      /**
       * Four cases of three record types in the target: two the running user
       * may not use there, one inactive there, and the last open to them.
       * With `region`, the last case names a region, through a lookup it may
       * not leave empty.
       */
      function fourCases(region?: string): void {
        vi.mocked(deps.describeFields).mockResolvedValue([
          { name: 'Id', queryable: true, createable: false, isReference: false },
          { name: 'Subject', queryable: true, createable: true, isReference: false },
          {
            name: 'RecordTypeId',
            queryable: true,
            createable: true,
            isReference: true,
            referenceTo: ['RecordType'],
          },
          ...(region
            ? [
                {
                  name: 'Region__c',
                  queryable: true,
                  createable: true,
                  isReference: true,
                  referenceTo: ['Region__c'],
                  nillable: false,
                },
              ]
            : []),
        ]);
        vi.mocked(deps.queryRecords).mockResolvedValue([
          { Id: ROOT_ID, Subject: 'A', RecordTypeId: SOURCE_RT },
          { Id: '500Fk00000CaSeBIAV', Subject: 'B', RecordTypeId: SOURCE_RT },
          { Id: '500Fk00000CaSeCIAV', Subject: 'C', RecordTypeId: LEGACY_SOURCE_RT },
          {
            Id: '500Fk00000CaSeDIAV',
            Subject: 'D',
            RecordTypeId: CUSTOMER_SOURCE_RT,
            ...(region ? { Region__c: region } : {}),
          },
        ]);
        deps.describeObject = vi.fn(async () => ({
          keyPrefix: '500',
          recordTypes: [
            ...CASE_RECORD_TYPES,
            {
              recordTypeId: LEGACY_RT,
              developerName: 'Legacy_Case',
              name: 'Legacy Case',
              available: false,
              active: false,
              master: false,
              defaultRecordTypeMapping: false,
            },
          ],
        }));
        executor = new ForgeExecutor(deps);
      }

      /** What the run's reports count failed of the cases, as its audit entry adds them up. */
      const failedIn = (errors: ReadonlyArray<{ objectApiName: string; failedCount: number }>) =>
        errors.filter((e) => e.objectApiName === 'Case').reduce((sum, e) => sum + e.failedCount, 0);

      it('says how many rows it held back, the one of a record type open to the user among them', async () => {
        fourCases();

        const summary = await executor.execute(
          makeGraph([makeNode('Case')]),
          'src',
          'tgt',
          onProgress,
          scoped,
        );

        expect(deps.insertRecords).not.toHaveBeenCalled();
        expect(progressEvents.filter((e) => e.objectName === 'Case').pop()).toMatchObject({
          status: 'error',
          message: `Held back Case, nothing written, 4 failed: ${LEGACY_REASON} ${PARTNER_REASON}${SKIPS}`,
        });
        // The four the line says, as the run's totals and its report count them.
        expect(summary.failedCount).toBe(4);
        expect(failedIn(summary.errors)).toBe(4);
      });

      it('counts with them the rows an exclusion held back as they were read, and says how many', async () => {
        // The case of the region the user left out was held back as it was
        // read: in the run's totals and its audit entry, and on no line, the
        // node ending on this one.
        fourCases(REGION);

        const summary = await executor.execute(
          makeGraph([makeNode('Case')]),
          'src',
          'tgt',
          onProgress,
          {
            ...scoped,
            excludedObjects: ['Region__c'],
          },
        );

        expect(deps.insertRecords).not.toHaveBeenCalled();
        expect(progressEvents.filter((e) => e.objectName === 'Case').pop()?.message).toBe(
          'Held back Case, nothing written, 4 failed, 1 of them held back for want of ' +
            `Region__c, excluded from this run: ${LEGACY_REASON} ${PARTNER_REASON}${SKIPS}`,
        );
        expect(summary.failedCount).toBe(4);
        expect(failedIn(summary.errors)).toBe(4);
      });
    });

    it('writes the object when every record type it uses is open to the running user', async () => {
      describeCaseWithRecordTypes();
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objectName, records) =>
        records.map((_, i) => ({ id: `500Fk0000000${i}NEW`, success: true, errors: [] })),
      );

      const summary = await executor.execute(
        makeGraph([makeNode('Case')]),
        'src',
        'tgt',
        onProgress,
        {
          rootRecordId: ROOT_ID,
          rootObjectApiName: 'Case',
          recordTypeMappings: [
            { sourceId: SOURCE_RT, targetId: CUSTOMER_RT, developerName: 'Customer_Case' },
          ],
        },
      );

      expect(summary.successCount).toBe(2);
      const written = vi.mocked(deps.insertRecords).mock.calls[0]![2];
      expect(written.map((r) => r.RecordTypeId)).toEqual([CUSTOMER_RT, CUSTOMER_RT]);
    });

    it('lets the platform choose when the run excludes RecordTypeId for the object', async () => {
      describeCaseWithRecordTypes();
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objectName, records) =>
        records.map((_, i) => ({ id: `500Fk0000000${i}NEW`, success: true, errors: [] })),
      );

      const summary = await executor.execute(
        makeGraph([makeNode('Case')]),
        'src',
        'tgt',
        onProgress,
        {
          rootRecordId: ROOT_ID,
          rootObjectApiName: 'Case',
          recordTypeMappings: [
            { sourceId: SOURCE_RT, targetId: PARTNER_RT, developerName: 'Partner_Case' },
          ],
          fieldExclusions: { Case: ['RecordTypeId'] },
        },
      );

      expect(summary.successCount).toBe(2);
      const written = vi.mocked(deps.insertRecords).mock.calls[0]![2];
      expect(written.every((r) => !('RecordTypeId' in r))).toBe(true);
    });

    it('writes as before when the run cannot read the target record types', async () => {
      describeCaseWithRecordTypes();
      deps.describeObject = vi.fn(async () => {
        throw new Error('describe blocked');
      });
      executor = new ForgeExecutor(deps);
      vi.mocked(deps.insertRecords).mockImplementation(async (_orgId, _objectName, records) =>
        records.map((_, i) => ({ id: `500Fk0000000${i}NEW`, success: true, errors: [] })),
      );

      const summary = await executor.execute(
        makeGraph([makeNode('Case')]),
        'src',
        'tgt',
        onProgress,
        {
          rootRecordId: ROOT_ID,
          rootObjectApiName: 'Case',
          recordTypeMappings: [
            { sourceId: SOURCE_RT, targetId: PARTNER_RT, developerName: 'Partner_Case' },
          ],
        },
      );

      expect(summary.successCount).toBe(2);
    });
  });
});
