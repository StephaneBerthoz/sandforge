import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import { DataOpsVerifyHandler } from './DataOpsVerifyHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';
import {
  LOOK_ALIKES,
  PERSONAL_NUMBERS,
  PHONE_NUMBERS,
  isFictional,
  numberField,
  rowOf,
  type NumberField,
} from '../../test/numberFields.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A person's number held as a number: a mobile typed in a Number field, a
 * social security, passport or card number. A masking of everything recognized
 * left each as it was, though it had read the field.
 */

const AUTOMATIC = 'tpl-auto-personal';

const NOTES = 'Rings back at 33612345678, card 4111111111111111.';

/** A contact holding `fields`, and a note that says two of them. */
function contact(n: number, fields: readonly NumberField[]): SlicedRow {
  return {
    Id: `003${String(n).padStart(12, '0')}AAA`,
    LastName: `Quist ${n}`,
    ...rowOf(fields),
    Notes__c: NOTES,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

describe("a masking of a person's numbers held as numbers", () => {
  let dir: string;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let verifier: DataOpsVerifyHandler;
  let runs = 0;
  let org: SlicedOrg;

  function connectTo(fields: readonly NumberField[], rows = [contact(1, fields)]): void {
    org = new SlicedOrg(rows, {
      types: { Notes__c: 'textarea', ...Object.fromEntries(fields.map((f) => [f.name, f.type])) },
      facts: Object.fromEntries(
        fields.map(({ name, precision, scale, unique, nillable }) => [
          name,
          // Labelled as Setup labels a new field, which the detector reads too.
          {
            label: name.replace(/__c$/, '').replace(/_/g, ' '),
            ...{ precision, scale, nillable },
            ...(unique ? { unique } : {}),
          },
        ]),
      ),
    });
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      tooling: { query: async (soql: string) => noFieldClassified(soql) },
    } as never);
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sandforge-number-fields-'));
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
    const backups = new BackupRecordStore(nodeBackupFiles(dir));
    handler.setBackupRecordStore(backups);
    verifier = new DataOpsVerifyHandler(deps);
    verifier.setBackupRecordStore(backups);
    handler.setDuplicatesSettle(0);
    handler.setTargetAutomation({
      read: async () => ({
        objectsRead: ['Contact'],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    });
    handler.setOnCommandLine(true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function send(
    type: string,
    payload: Record<string, unknown>,
    id = `run-${++runs}`,
  ): Promise<Record<string, unknown>> {
    const to = type === 'dataops:anonymize:verify' ? verifier : handler;
    await to.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as unknown as BaseMessage),
    );
    const answer = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as { type: string; payload: Record<string, unknown> })
      .filter((m) => m.type === `${type}:response` || m.type === 'dataops:error')
      .at(-1);
    if (!answer) throw new Error(`${type} was not answered`);
    return answer.payload;
  }

  /** Mask every contact with the automatic template, everything recognized. */
  const mask = () =>
    send('dataops:anonymize', {
      orgId: 'org-1',
      templateId: AUTOMATIC,
      objects: ['Contact'],
      snapshot: true,
    });

  /** Whether the org holds none of the values the backup kept, and what is said where it does. */
  const verify = (backupId: string) =>
    send('dataops:anonymize:verify', { orgId: 'org-1', backupId });

  it('writes a made-up number over each, in the texts of the record too, and leaves what looks like one', async () => {
    const fields = [...PERSONAL_NUMBERS, ...LOOK_ALIKES];
    connectTo(fields);

    const result = await mask();

    expect(result).toMatchObject({ status: 'success', recordsProcessed: 1 });
    const [row] = org.rows;
    for (const { name, value } of PERSONAL_NUMBERS) {
      expect(typeof row[name], name).toBe('number');
      expect(row[name], name).not.toBe(value);
      expect(JSON.stringify(row), name).not.toContain(String(value));
    }
    for (const { name } of PHONE_NUMBERS) expect(isFictional(row[name]), name).toBe(true);
    expect(row).toMatchObject(rowOf(LOOK_ALIKES));
  });

  it('is verified from the backup it took, and a restore puts back the numbers they were', async () => {
    const fields = [...PERSONAL_NUMBERS, ...LOOK_ALIKES];
    connectTo(fields);
    const result = await mask();
    const { operationId } = result.snapshot as { operationId: string };

    expect(await verify(operationId)).toMatchObject({ verdict: 'clean' });

    // One of them put back by hand is a number the masking left: said.
    org.rows[0].NIR__c = rowOf(PERSONAL_NUMBERS).NIR__c;
    const again = await verify(operationId);
    expect(again).toMatchObject({ verdict: 'left' });
    expect(JSON.stringify(again)).toContain('NIR__c');
    expect(JSON.stringify(again)).not.toContain(String(rowOf(PERSONAL_NUMBERS).NIR__c));

    // And one copied into a text the masking went over.
    org.rows[0].NIR__c = 185_099_999_999_999;
    org.rows[0].Notes__c = 'Rings back at +33 6 12 34 56 78.';
    expect(await verify(operationId)).toMatchObject({
      verdict: 'left',
      objects: [{ elsewhere: [{ fieldApiName: 'Notes__c', as: 'phone', records: 1 }] }],
    });

    await send('dataops:rollback', { orgId: 'org-1', operationId });
    expect(org.rows[0]).toMatchObject(contact(1, fields));
  });

  it('leaves a 0, nobody’s number, and its verification counts none left', async () => {
    const fields = PERSONAL_NUMBERS.map((field) => ({ ...field, value: 0 }));
    connectTo([...PERSONAL_NUMBERS], [contact(1, PERSONAL_NUMBERS), contact(2, fields)]);
    const result = await mask();
    const { operationId } = result.snapshot as { operationId: string };

    expect(org.rows[1]).toMatchObject(rowOf(fields));
    expect(isFictional(org.rows[0].Mobile__c)).toBe(true);
    expect(await verify(operationId)).toMatchObject({ verdict: 'clean' });
  });

  it('empties a number the org takes once, as it does a text, and gives each its own where one is required', async () => {
    const rows = (field: NumberField) =>
      Array.from({ length: 50 }, (_, i) => contact(i + 1, [{ ...field, value: 612_345_600 + i }]));
    const unique = numberField('Mobile__c', 0, { unique: true });
    connectTo([unique], rows(unique));
    expect(await mask()).toMatchObject({ status: 'success', recordsProcessed: 50 });
    expect(new Set(org.rows.map((row) => row.Mobile__c ?? null))).toEqual(new Set([null]));

    const required = { ...unique, nillable: false };
    connectTo([required], rows(required));
    expect(await mask()).toMatchObject({ status: 'success', recordsProcessed: 50 });
    const written = org.rows.map((row) => row.Mobile__c);
    expect(new Set(written).size).toBe(50);
    expect(written.every(isFictional)).toBe(true);
  });
});
