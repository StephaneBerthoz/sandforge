/**
 * A CSV import of columns mapped as the page maps them, from the describe the
 * Seed page is answered: a number, a date and a checkbox have a length of 0
 * there, and any file with one of them was refused at its check, as a payload
 * that did not hold.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, CsvValidationResult, SeedFieldInfo } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import { SeedOpsHandler } from './SeedOpsHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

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

/** One field as an org describes it, of a length of 0 unless it holds text. */
const describedField = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  label: name,
  type,
  length: 0,
  createable: true,
  nillable: true,
  defaultValue: null,
  defaultedOnCreate: false,
  ...over,
});

const OPPORTUNITY = {
  name: 'Opportunity',
  label: 'Opportunity',
  recordTypeInfos: [],
  fields: [
    describedField('Name', 'string', { length: 120, nillable: false }),
    describedField('Amount', 'currency', { precision: 18, scale: 2 }),
    describedField('CloseDate', 'date', { nillable: false }),
    describedField('Reviewed__c', 'boolean', {
      nillable: false,
      defaultValue: false,
      defaultedOnCreate: true,
    }),
  ],
};

describe('SeedCsvHandler — the columns of a real describe', () => {
  let deps: HandlerDeps;
  let handler: SeedCsvHandler;

  const message = (type: string, payload: Record<string, unknown>): InboundRequest =>
    inboundRequest({ id: `msg-${type}`, type, timestamp: 1, payload } as BaseMessage);
  const posted = (type: string) =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);

  /** An import of `rows`, its columns mapped onto the fields the page is told. */
  async function importOf(rows: Record<string, string>[]): Promise<Record<string, unknown>> {
    await new SeedOpsHandler(deps).handle(
      message('seed:describe-object', { orgId: 'tgt-org', objectApiName: 'Opportunity' }),
    );
    const fields = posted('seed:describe-object:response')[0].payload.fields as Array<
      Pick<SeedFieldInfo, 'type'> & { fieldApiName: string; length: number }
    >;
    return {
      orgId: 'tgt-org',
      objectApiName: 'Opportunity',
      records: rows,
      columnMappings: fields.map((f) => ({
        csvHeader: f.fieldApiName,
        sfFieldApiName: f.fieldApiName,
        sfFieldType: f.type,
        sfFieldLength: f.length,
      })),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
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
      infraServices: { productionGuard: new ProductionGuard() },
      nextId: () => String(++id),
    } as unknown as HandlerDeps;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: vi.fn().mockResolvedValue(OPPORTUNITY),
    } as never);
    writer.insert.mockImplementation(async (_object: string, rows: unknown[]) =>
      rows.map((_, n) => ({ id: `006${String(n).padStart(12, '0')}AAA`, success: true })),
    );
    handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 1,
      }),
    });
  });

  it('checks a file with a number, a date and a checkbox, and writes each as its type', async () => {
    const payload = await importOf([
      { Name: 'Renewal', Amount: '1250.50', CloseDate: '2026-12-31', Reviewed__c: 'TRUE' },
    ]);

    await handler.handle(message('seed:csv:validate', payload));
    expect(posted('seed:csv:error')).toEqual([]);
    expect(posted('seed:csv:validate:response')[0].payload).toMatchObject({ valid: true });

    await handler.handle(message('seed:csv:execute', payload));
    await vi.waitFor(() => expect(posted('seed:csv:execute:response')).toHaveLength(1));
    expect(writer.insert.mock.calls[0][1]).toEqual([
      { Name: 'Renewal', Amount: 1250.5, CloseDate: '2026-12-31', Reviewed__c: true },
    ]);
  });

  it('refuses at the check the values the org would refuse in the import', async () => {
    const payload = await importOf([
      { Name: 'Renewal', Amount: '12,5', CloseDate: '31/12/2026', Reviewed__c: 'VRAI' },
    ]);

    await handler.handle(message('seed:csv:validate', payload));
    const verdict = posted('seed:csv:validate:response')[0]
      .payload as unknown as CsvValidationResult;
    expect(verdict.valid).toBe(false);
    expect(verdict.errors.map((e) => [e.column, e.expected])).toEqual([
      ['Amount', 'number'],
      ['CloseDate', 'date'],
      ['Reviewed__c', 'checkbox'],
    ]);
  });

  it('names the fields every new record needs and no column goes to, where it said the file valid', async () => {
    const payload = await importOf([{ Name: 'Renewal', Amount: '1250.50' }]);
    const columnMappings = (payload.columnMappings as { sfFieldApiName: string }[]).filter((m) =>
      ['Name', 'Amount'].includes(m.sfFieldApiName),
    );

    await handler.handle(message('seed:csv:validate', { ...payload, columnMappings }));

    // Reviewed__c needs a value too, which the org gives it.
    expect(posted('seed:csv:validate:response')[0].payload).toMatchObject({
      valid: false,
      errorCount: 0,
      requiredUnmapped: [{ field: 'CloseDate', label: 'CloseDate' }],
    });
  });

  it('sends the good rows of a file with a misread cell, and counts that row as failed, unsent', async () => {
    // One such cell may have the org refuse the call that holds it whole.
    const good = { CloseDate: '2026-12-31', Reviewed__c: 'no' };
    const payload = await importOf([
      { Name: 'First', Amount: '10', ...good },
      { Name: 'Second', Amount: '12,5', ...good },
      { Name: 'Third', Amount: '', ...good },
    ]);

    await handler.handle(message('seed:csv:execute', payload));
    await vi.waitFor(() => expect(posted('seed:csv:execute:response')).toHaveLength(1));

    const sent = writer.insert.mock.calls.flatMap(([, rows]) => rows as { Name: string }[]);
    expect(sent.map((row) => row.Name)).toEqual(['First', 'Third']);
    expect(posted('seed:csv:execute:response')[0].payload).toMatchObject({
      insertedCount: 2,
      failedCount: 1,
      errors: [
        'Row 2 was not sent: its column "Amount" takes a number with a dot and no spaces, such as 1234.56.',
      ],
      // For the page to say it in its own language.
      rowsNotSent: [
        {
          said: 'Row 2 was not sent: its column "Amount" takes a number with a dot and no spaces, such as 1234.56.',
          row: 2,
          column: 'Amount',
          expected: 'number',
        },
      ],
    });
  });

  it('says of a file how many rows Proceed Anyway leaves out, and announces the others alone', async () => {
    const good = { CloseDate: '2026-12-31', Reviewed__c: 'no' };
    const payload = await importOf([
      { Name: 'First', Amount: '10', ...good },
      // Two cells of one row it cannot read: one row left out.
      { Name: 'Second', Amount: '12,5', CloseDate: '31/12/2026', Reviewed__c: 'no' },
      // Empty where a value is needed: sent, for the org to refuse.
      { Name: '', Amount: '20', ...good },
    ]);

    await handler.handle(message('seed:csv:validate', payload));
    expect(posted('seed:csv:validate:response')[0].payload).toMatchObject({
      errorRowCount: 2,
      unsentRowCount: 1,
    });

    await handler.handle(message('seed:csv:execute', payload));
    await vi.waitFor(() => expect(posted('seed:csv:execute:response')).toHaveLength(1));
    expect(JSON.stringify(posted('operation:started')[0].payload)).toContain(
      'CSV import 2 record(s) into Opportunity',
    );
  });
});
