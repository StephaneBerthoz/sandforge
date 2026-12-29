import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import * as path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage, DataOpsAutomationAnswer } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { storageWrittenDirOf } from '../../modules/forge/storageWritten.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking started while another program of this machine masks the same org:
 * told by the note each leaves with its process, before it reads a value to
 * keep. The other program is the one that started this process, whose number
 * the note carries: alive, and not this one.
 */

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
const ORG_ID = '00D000000000001AAA';

const contacts = (): SlicedRow[] =>
  Array.from({ length: 5 }, (_, i) => ({
    Id: `003${String(i + 1).padStart(12, '0')}AAA`,
    FirstName: `First${i + 1}`,
    LastName: `Last${i + 1}`,
    Email: `person${i + 1}@example.com`,
    Phone: '+33 1 00 00 01',
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    CreatedDate: '2020-01-01T00:00:00.000Z',
  }));

const notes = (): string => path.join(storageWrittenDirOf(), `${ORG_ID.slice(0, 15)}.ndjson`);

/** The note another program leaves as its masking begins. */
function otherBegins(): void {
  mkdirSync(storageWrittenDirOf(), { recursive: true });
  const begun = {
    at: new Date().toISOString(),
    begunMB: 0,
    run: 'run-other',
    pid: process.ppid,
    host: hostname(),
    action: 'anonymize_execute',
    side: 'terminal',
  };
  appendFileSync(notes(), `${JSON.stringify(begun)}\n`);
}

/** What the notes say of a run of this process: begun, and ended. */
function notedOf(run: string): { begun: boolean; ended: boolean } {
  const lines = existsSync(notes())
    ? readFileSync(notes(), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line['run'] === run)
    : [];
  return {
    begun: lines.some((line) => 'begunMB' in line),
    ended: lines.some((line) => 'wrote' in line),
  };
}

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — a masking while another program of this machine masks the org', () => {
  let config: ConfigStore;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let org: SlicedOrg;
  /** Called as what the org runs is read: past the gate's own look at the notes. */
  let asAutomationIsRead: () => void;
  /** Called with each statement before the org answers it. */
  let beforeQuery: (soql: string) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    rmSync(storageWrittenDirOf(), { recursive: true, force: true });
    asAutomationIsRead = () => undefined;
    beforeQuery = () => undefined;
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      // Asked for by the alias, as the command line names an org.
      orgManager: { getOrg: vi.fn(() => ({ alias: 'uat', orgType: 'Sandbox', orgId: ORG_ID })) },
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
      read: async () => {
        asAutomationIsRead();
        return {
          objectsRead: ['Contact'],
          objects: [],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        };
      },
    });
    org = new SlicedOrg(contacts(), { fields: FIELDS, beforeQuery: (soql) => beforeQuery(soql) });
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
  });

  async function send(type: string, payload: Record<string, unknown>, id: string): Promise<void> {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  function last(type: string): Record<string, unknown> | undefined {
    return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Posted)
      .filter((m) => m.type === type)
      .at(-1)?.payload;
  }

  const mask = (more: Record<string, unknown> = {}): Promise<void> =>
    send(
      'dataops:anonymize',
      {
        orgId: 'uat',
        templateId: 'tpl-gdpr-standard',
        objects: ['Contact'],
        snapshot: true,
        ...more,
      },
      'run-own',
    );
  const updates = (): number => org.journal.filter((call) => call.kind === 'update').length;

  it('refuses it before it keeps a value, naming the run and what goes on all the same', async () => {
    otherBegins();
    await mask();

    const refused = last('dataops:error');
    expect(refused?.['code']).toBe('MASKING_UNDER_WAY');
    expect(refused?.['message']).toContain('run run-other');
    expect(refused?.['message']).toContain(`process ${process.ppid}`);
    expect(refused?.['message']).toContain('--accept-other-masking');
    expect(updates()).toBe(0);
    expect(config.has('backup:run-own-snapshot')).toBe(false);
    expect(notedOf('run-own')).toEqual({ begun: false, ended: false });
  });

  it('masks beside it once that was accepted', async () => {
    otherBegins();
    await mask({ acceptOtherMasking: true });

    expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
    expect(org.rows.every((row) => !String(row['Email']).startsWith('person'))).toBe(true);
  });

  it('stops before it keeps a value when the other noted itself first, both having seen none', async () => {
    asAutomationIsRead = otherBegins;
    await mask();

    expect(last('dataops:error')?.['code']).toBe('MASKING_UNDER_WAY');
    expect(updates()).toBe(0);
    expect(config.has('backup:run-own-snapshot')).toBe(false);
    // Its own note is closed: it holds back nothing that starts after it.
    expect(notedOf('run-own')).toEqual({ begun: true, ended: true });
  });

  it.each([
    ['of whole objects', {}],
    ['in slices', { slices: true }],
  ])(
    '%s, says to the others that it goes on from before its snapshot to its end',
    async (_, more) => {
      const seen: Array<{ begun: boolean; ended: boolean }> = [];
      beforeQuery = (soql) => {
        if (/^SELECT Id, .*Email/.test(soql)) seen.push(notedOf('run-own'));
      };
      await mask(more);

      expect(last('dataops:anonymize:response')).toMatchObject({ status: 'success' });
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((note) => note.begun && !note.ended)).toBe(true);
      expect(notedOf('run-own')).toEqual({ begun: true, ended: true });
    },
  );

  it('tells the page of it before its question, whose box lets it go, and tells an erasure nothing', async () => {
    otherBegins();
    const asked = {
      orgId: 'uat',
      act: 'masking',
      objects: [{ objectApiName: 'Contact', records: 5 }],
      acceptAutomation: true,
    };
    await send('dataops:automation', { ...asked, fromPage: true }, 'read-1');
    const answer = last('dataops:automation:response') as unknown as DataOpsAutomationAnswer;
    expect(answer.otherMaskings).toEqual([
      expect.objectContaining({ runId: 'run-other', pid: process.ppid, side: 'terminal' }),
    ]);
    expect(answer.refusals.map((refusal) => refusal.code)).toEqual(['MASKING_UNDER_WAY']);
    expect(answer.refusals[0].message).toContain("the confirmation's box");

    await send('dataops:automation', { ...asked, acceptOtherMasking: true }, 'read-2');
    expect(last('dataops:automation:response')).toMatchObject({ refusals: [] });

    await send('dataops:automation', { ...asked, erasure: true }, 'read-3');
    expect(last('dataops:automation:response')).toMatchObject({ refusals: [] });
  });
});
