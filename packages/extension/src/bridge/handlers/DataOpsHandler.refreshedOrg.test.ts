import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { stoppingPointOf } from '../../test/keptMaskings.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking left stopped in the panel, whose sandbox is refreshed before its
 * resume: the registry keeps the sandbox under its id, and another org
 * answers there, the records the run had gone past back in clear.
 */

const ORG = '00D000000000001AAA';
const REFRESHED = '00D000000000003AAA';
const FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'CreatedDate',
];
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

const contacts = (): SlicedRow[] =>
  Array.from({ length: 5 }, (_, i) => ({
    Id: idOf(i + 1),
    FirstName: `First${i + 1}`,
    LastName: `Last${i + 1}`,
    Email: `person${i + 1}@example.com`,
    Phone: '+33 1 00 00 01',
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    CreatedDate: '2020-01-01T00:00:00.000Z',
  }));

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — a masking of a sandbox refreshed since', () => {
  let config: ConfigStore;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let org: SlicedOrg;
  /** What the panel saw answer for the sandbox last, by its 15 characters. */
  let seen: string | undefined;

  /** The sandbox reaches this org from now on, its contacts in clear. */
  function answers(organizationId: string): void {
    org = new SlicedOrg(contacts(), { fields: FIELDS });
    seen = organizationId.slice(0, 15);
    const conn = org.connection as { query: (...asked: unknown[]) => Promise<unknown> };
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...conn,
      query: async (soql: string, options?: unknown) =>
        soql === 'SELECT Id FROM Organization'
          ? { records: [{ Id: organizationId }], done: true, totalSize: 1 }
          : conn.query(soql, options),
    } as never);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'uat', orgType: 'Sandbox', orgId: ORG })) },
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
      sandboxRefreshes: { organizationIdOf: () => seen, refreshesOf: () => [] },
      nextId: () => 'reply',
    } as unknown as HandlerDeps;
    const files = new Map<string, string>();
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(
      new BackupRecordStore({
        storagePath: '/storage',
        readFile: async (p) => files.get(p) ?? '',
        writeFile: async (p, content) => void files.set(p, content),
        appendFile: async (p, content) => void files.set(p, (files.get(p) ?? '') + content),
        exists: async (p) => files.has(p),
        readLines: async function* (p) {
          yield* (files.get(p) ?? '').split('\n');
        },
        mkdir: async () => undefined,
        rm: async (p) => void files.delete(p),
        listFiles: async () => [],
      }),
    );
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
    answers(ORG);
  });

  const OF = { orgId: ORG, templateId: 'tpl-gdpr-standard', objects: ['Contact'] };

  async function send(
    type: string,
    payload: Record<string, unknown>,
    id: string,
    answer: string,
  ): Promise<Record<string, unknown> | undefined> {
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((call) => call[0] as Posted)
      .filter((message) => message.type === answer)
      .at(-1)?.payload;
  }
  const inClear = (): number[] =>
    [1, 2, 3, 4, 5].filter((n) => org.row(idOf(n))?.['Email'] === `person${n}@example.com`);

  it.each([
    { kind: 'of whole objects', more: { snapshot: true }, named: 'run run-1' },
    { kind: 'in slices', more: { slices: true, snapshot: true }, named: 'set run-1' },
  ])('$kind, is not offered to resume, nor resumed there', async ({ more, named }) => {
    org.refuse.set(idOf(3), 'Not today');
    await send('dataops:anonymize', { ...OF, ...more }, 'run-1', 'dataops:anonymize:response');
    org.refuse.clear();
    expect(inClear()).toEqual([3]);
    expect(handler.waiting.saidOn(ORG)).toMatchObject([{ resume: { objects: ['Contact'] } }]);
    const resumeFrom = stoppingPointOf(config, ORG, OF.templateId)?.['id'];

    answers(REFRESHED);

    expect(handler.waiting.saidOn(ORG)).toMatchObject([{ notResumed: 'otherOrg' }]);
    const asked = more.slices ? { ...OF, slices: true } : OF;
    const offered = await send(
      'dataops:anonymize:coverage',
      asked,
      'coverage',
      'dataops:anonymize:coverage:response',
    );
    const said = `${named} masked org ${ORG.slice(0, 15)}, and uat is org ${REFRESHED.slice(0, 15)}`;
    expect(offered).not.toHaveProperty('checkpoint');
    expect(offered?.['resumeRefused']).toContain(said);

    const refused = await send(
      'dataops:anonymize',
      { ...asked, resumeFrom },
      'run-2',
      'dataops:error',
    );
    expect(refused).toMatchObject({ code: 'NOTHING_TO_RESUME' });
    expect(refused?.['message']).toContain(said);
    expect(inClear()).toEqual([1, 2, 3, 4, 5]);
  });
});
