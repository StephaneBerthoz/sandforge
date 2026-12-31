import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import type { BaseMessage } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { orgStamp } from '../../test/memoryRemovalOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';
import { LONG, startReading, textsRead } from '../../test/textsRead.js';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../modules/dataops/textRedaction.js', async (original) =>
  (await import('../../test/textsRead.js')).longText(original),
);
vi.mock('../../modules/dataops/shortTextRedaction.js', async (original) =>
  (await import('../../test/textsRead.js')).shortText(original),
);

/*
 * The Cancel of a masking in place, pressed while it anonymizes the texts of a
 * page, or of what it reads again: it is heard between two records, and nothing
 * of what was being anonymized is written. A run that held the process would
 * hear it once the last of them is read.
 */

/** The records of a page: a call of update takes them all. */
const RECORDS = 200;
/** The records read before the Cancel, of the page or of what is read again. */
const BEFORE_THE_CANCEL = 10;
const RUN = 'run-1';

const idOf = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — a Cancel pressed while it anonymizes texts', () => {
  let folder: string;
  let config: ConfigStore;
  let registry: BackgroundOperationRegistry;
  let posted: Posted[];
  let handler: DataOpsHandler;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-host-held-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    registry = new BackgroundOperationRegistry();
    posted = [];
    let ids = 0;
    handler = new DataOpsHandler({
      log: vi.fn(),
      broker: { postToWebview: (message: Posted) => posted.push(message) },
      stateSync: {},
      orgManager: { getOrg: () => ({ alias: 'ORG', orgType: 'Sandbox' }) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: async () => true }),
        backgroundRegistry: registry,
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps);
    handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(folder)));
    handler.setDuplicatesSettle(0);
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    } as never);
  });

  afterEach(() => {
    startReading();
    rmSync(folder, { recursive: true, force: true });
  });

  /** An org of one object, whose `Description` is the text a masking anonymizes. */
  function orgOf(objectApiName: string, rows: readonly SlicedRow[]): SlicedOrg {
    new AnonymizationTemplateStore(config).save({
      ...{ id: 'tpl-texts', name: 'Texts', description: '', complianceFramework: 'custom' },
      rules: [
        { fieldPattern: `${objectApiName}.Description`, ruleType: 'redact', description: '' },
      ],
      saved: true,
      createdAt: '2026-11-01T10:00:00.000Z',
    });
    return new SlicedOrg(rows, { objectApiName, types: { Description: 'textarea' } });
  }

  /** Mask the texts of the org, its Cancel pressed once `after` of them are read. */
  async function maskCancelledAfter(
    after: number,
    org: SlicedOrg,
    connection = org.connection,
  ): Promise<Record<string, unknown>> {
    vi.mocked(getJsforceConnection).mockResolvedValue(connection as never);
    startReading(after, () => void registry.abort(RUN));
    const payload = { orgId: 'org-1', templateId: 'tpl-texts', objects: [org.objectApiName] };
    const type = 'dataops:anonymize';
    await handler.handle(
      inboundRequest({ id: RUN, type, timestamp: Date.now(), payload } as BaseMessage),
    );
    const answer = posted.find((message) => message.type === 'dataops:anonymize:response');
    if (!answer) throw new Error(JSON.stringify(posted.at(-1)?.payload));
    return answer.payload;
  }

  const updatesOf = (org: SlicedOrg): number =>
    org.journal.filter(({ kind }) => kind === 'update').length;

  /** Contacts, each with a text that says how to reach them. */
  const contacts = (): SlicedRow[] =>
    Array.from({ length: RECORDS }, (_, i) => ({
      Id: idOf('003', i + 1),
      Description: `${LONG} : écrire à personne${i + 1}@example.com avant la visite.`,
      CreatedDate: '2020-01-01T00:00:00.000Z',
      LastModifiedDate: '2020-01-01T00:00:00.000Z',
    }));

  it('stops between two records of the page it read: no update is sent, and no record is counted', async () => {
    const org = orgOf('Contact', contacts());

    const answer = await maskCancelledAfter(BEFORE_THE_CANCEL, org);

    expect(textsRead()).toBeLessThan(RECORDS / 2);
    expect(updatesOf(org)).toBe(0);
    expect(answer).toMatchObject({ cancelled: true, recordsProcessed: 0 });
    expect(org.rows.map((row) => row.Description)).toEqual(
      contacts().map((row) => row.Description),
    );
  });

  it('stops between two records changed since their page was read, as it anonymizes them again: each keeps its text', async () => {
    const org = orgOf('Contact', contacts());
    const { connection } = org;
    const send = connection.request as (call: { url: string }) => Promise<unknown>;
    const rewritten = (n: number): string =>
      `${LONG} : personne${n}@example.com a répondu, rien à faire.`;
    let typed = false;
    // A colleague saves each of them as the first update leaves.
    connection.request = async (call: { url: string }) => {
      if (!typed && call.url.endsWith('/composite/sobjects')) {
        typed = true;
        org.rows.forEach((row, i) =>
          Object.assign(row, {
            Description: rewritten(i + 1),
            LastModifiedDate: orgStamp(Date.now() + 1_000),
          }),
        );
      }
      return send(call);
    };

    const answer = await maskCancelledAfter(RECORDS + BEFORE_THE_CANCEL, org, connection);

    expect(textsRead()).toBeGreaterThan(RECORDS);
    expect(textsRead()).toBeLessThan(RECORDS * 1.5);
    expect(updatesOf(org)).toBe(1);
    expect(answer).toMatchObject({ cancelled: true, recordsProcessed: 0 });
    // The org refused none for good: a resume masks them.
    expect(answer.message).toContain('Resume masks only what this run left.');
    expect(org.rows.map((row) => row.Description)).toEqual(
      org.rows.map((_, i) => rewritten(i + 1)),
    );
  });

  it("stops between two copies of an event it reads again in the invitees' calendars: it says it read none", async () => {
    const event = {
      Description: `${LONG} : écrire à personne@example.com avant la visite.`,
      IsArchived: false,
      CreatedDate: '2020-01-01T00:00:00.000Z',
    };
    const org = orgOf('Event', [
      { Id: idOf('00U', 1), IsChild: false, ...event },
      ...Array.from({ length: RECORDS }, (_, i) => ({
        ...{ Id: idOf('00U', i + 2), IsChild: true, ...event },
      })),
    ]);

    // The event is written, and its copies, which Salesforce writes with it, read again.
    const answer = await maskCancelledAfter(1 + BEFORE_THE_CANCEL, org);

    expect(updatesOf(org)).toBe(1);
    expect(textsRead()).toBeLessThan(RECORDS / 2);
    expect(answer).toMatchObject({
      objects: [{ objectApiName: 'Event', copiesLeft: RECORDS, copiesNotRead: RECORDS }],
    });
  });
});
