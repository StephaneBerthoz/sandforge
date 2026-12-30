import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage, ForgeTargetAutomation } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import type { RunKeyStore } from '../../modules/dataops/slices/runKeyStore.js';
import { orgStamp } from '../../test/memoryRemovalOrg.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking that stopped, a value someone types on a record it left, the
 * masking taken up, then the restore of its snapshot: the value typed is what
 * the restore gives back, and both say how many were changed so. The org is in
 * memory, and refuses what the real one refuses (`SlicedOrg`).
 */

const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const LONG_AGO = '2020-01-01T00:00:00.000Z';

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
  'LastModifiedDate',
  'LastModifiedById',
];

/** So many minutes after the first run began. */
const minutes = (n: number): Date => new Date(Date.parse('2026-12-01T09:00:00.000Z') + n * 60_000);

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

function contact(n: number): SlicedRow {
  return {
    Id: idOf(n),
    FirstName: `First${n}`,
    LastName: `Last${n}`,
    Email: `person${n}@example.com`,
    Phone: `+33 1 00 00 ${String(n % 100).padStart(2, '0')}`,
    MailingStreet: `${n} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    CreatedDate: LONG_AGO,
    LastModifiedDate: LONG_AGO,
    LastModifiedById: COLLEAGUE,
  };
}

/** What the org runs on Contact: nothing, or a trigger. */
function automation(trigger = false): ForgeTargetAutomation {
  const triggers = [{ name: 'ContactTrigger', events: ['afterUpdate' as const] }];
  return {
    objectsRead: ['Contact'],
    objects: trigger ? [{ objectApiName: 'Contact', flows: [], triggers }] : [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  };
}

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — what someone types between the stop of a masking and its resume', () => {
  let folder: string;
  let config: ConfigStore;
  let runs: ForgeTargetAutomation;
  let keys: Map<string, string>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: minutes(0) });
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-typed-between-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    runs = automation();
    keys = new Map();
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(folder, { recursive: true, force: true });
    vi.mocked(getJsforceConnection).mockReset();
  });

  /** A handler of a process of its own over the test's store, with `files: false` on a host that keeps none. */
  function processOver(options: { files?: boolean } = {}) {
    let ids = 0;
    const posted: Posted[] = [];
    const deps = {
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
      },
      nextId: () => `msg-${++ids}`,
    } as unknown as HandlerDeps;
    const handler = new DataOpsHandler(deps);
    if (options.files !== false) {
      handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(folder)));
    }
    handler.setRunKeyStore({
      save: async (setId: string, key: string) => void keys.set(setId, key),
      load: async (setId: string) => keys.get(setId),
      delete: async (setId: string) => void keys.delete(setId),
    } satisfies RunKeyStore);
    handler.setTargetAutomation({ read: async () => runs });
    handler.setDuplicatesSettle(0);
    handler.setOnCommandLine(true);
    const last = (type: string): Posted | undefined => posted.filter((m) => m.type === type).at(-1);
    const send = async (type: string, payload: Record<string, unknown>, id = type) => {
      await handler.handle(
        inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
      );
      return last(`${type}:response`)?.payload ?? last('dataops:error')?.payload ?? {};
    };
    return { send, last };
  }

  const MASK = {
    orgId: 'org-1',
    templateId: 'tpl-gdpr-standard',
    objects: ['Contact'],
    snapshot: true,
    acceptAutomation: true,
  };

  /** An org of `count` contacts. */
  function orgOf(count: number, options: ConstructorParameters<typeof SlicedOrg>[1] = {}) {
    const rows = Array.from({ length: count }, (_, i) => contact(i + 1));
    const org = new SlicedOrg(rows, { fields: FIELDS, runUser: RUN_USER, ...options });
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    return org;
  }

  /** Someone sets `values` on the `n`-th contact, now. */
  function types(org: SlicedOrg, n: number, values: Record<string, unknown>, by = RUN_USER): void {
    const row = org.row(idOf(n));
    if (!row) throw new Error(`no contact ${n}`);
    Object.assign(row, values, { LastModifiedDate: orgStamp(Date.now()), LastModifiedById: by });
  }

  /** The masking taken up where the last one stopped, by a process of its own. */
  async function resumed(options: { files?: boolean; slices?: boolean } = {}) {
    const { send } = processOver(options);
    const { orgId, templateId, objects } = MASK;
    const coverage = await send('dataops:anonymize:coverage', { orgId, templateId, objects });
    const resumeFrom = (coverage.checkpoint as { id: string } | undefined)?.id;
    expect(coverage).toMatchObject({ checkpoint: { id: 'run-1' } });
    // A resume of whole objects takes no snapshot again.
    const more = options.slices ? { slices: true, snapshot: true } : { snapshot: undefined };
    return send('dataops:anonymize', { ...MASK, ...more, resumeFrom }, 'run-2');
  }

  /** The snapshot of the first run given back whole, once no call of it can land any more. */
  const restored = (operationId = 'run-1-snapshot', options: { files?: boolean } = {}) => {
    vi.setSystemTime(Date.now() + 15 * 60_000);
    return processOver(options).send(
      'dataops:rollback',
      { orgId: 'org-1', operationId, acceptAutomation: true },
      'back',
    );
  };

  it('gives back the number typed on a record the org had refused, and says so twice', async () => {
    const org = orgOf(3);
    org.refuse.set(idOf(2), 'This contact is locked.');
    const first = await processOver().send('dataops:anonymize', MASK, 'run-1');
    expect(first).toMatchObject({ status: 'partial', recordsNotMasked: 1 });
    org.refuse.clear();
    types(org, 2, { Phone: '+33 6 11 22 33 46' });

    const masked = await resumed();
    expect(masked).toMatchObject({
      status: 'success',
      objects: [{ objectApiName: 'Contact', changedSince: 1 }],
    });
    expect(masked.message).toContain(
      '1 record(s) had changed since snapshot run-1-snapshot read them (Contact 1)',
    );
    expect(org.row(idOf(2))?.Phone).not.toBe('+33 6 11 22 33 46');

    const back = await restored();
    expect(org.row(idOf(2))).toMatchObject({
      Phone: '+33 6 11 22 33 46',
      FirstName: 'First2',
      Email: 'person2@example.com',
    });
    expect(org.row(idOf(1))).toMatchObject({ Phone: '+33 1 00 00 01', FirstName: 'First1' });
    expect(back).toMatchObject({ status: 'success', changedSince: { latest: 1 } });
    expect(back.message).toContain('1 of them had changed between the snapshot and their masking');
  });

  /** The connection drops as the org answers its `nth` update, which it has taken. */
  function losing(nth: number): { afterUpdate: () => void } {
    let updates = 0;
    return {
      afterUpdate: () => {
        updates += 1;
        if (updates === nth)
          throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      },
    };
  }

  const TYPED = { Phone: '+33 6 11 22 33 46' };

  it('gives back what was typed on a record the lost call had masked, and the first value of its other fields', async () => {
    const org = orgOf(450, losing(2));
    const first = await processOver().send('dataops:anonymize', MASK, 'run-1');
    expect(first).toMatchObject({ maskingStopped: { resume: { id: 'run-1' } } });
    // Masked by the call no answer came for, then typed over; and one the run never reached.
    expect(org.row(idOf(300))?.FirstName).not.toBe('First300');
    types(org, 300, TYPED);
    types(org, 440, { Email: 'typed440@example.com', Phone: null });

    expect(await resumed()).toMatchObject({
      status: 'success',
      objects: [{ changedSince: 2, changedSinceIds: [idOf(300), idOf(440)] }],
    });
    expect(org.row(idOf(300))?.Phone).not.toBe(TYPED.Phone);
    expect(org.row(idOf(440))?.Email).not.toBe('typed440@example.com');

    expect(await restored()).toMatchObject({ status: 'success', changedSince: { latest: 2 } });
    expect(org.row(idOf(300))).toMatchObject({
      ...{ FirstName: 'First300', LastName: 'Last300', Email: 'person300@example.com' },
      ...TYPED,
    });
    expect(org.row(idOf(440))).toMatchObject({
      ...{ FirstName: 'First440', Email: 'typed440@example.com', Phone: null },
    });
    expect(org.row(idOf(250))).toMatchObject({ FirstName: 'First250', Phone: '+33 1 00 00 50' });
  });

  it('keeps the value typed last when the masking stopped twice, and counts the record once', async () => {
    const org = orgOf(3);
    org.refuse.set(idOf(2), 'This contact is locked.');
    await processOver().send('dataops:anonymize', MASK, 'run-1');
    types(org, 2, TYPED);
    expect(await resumed()).toMatchObject({ status: 'failure', objects: [{ changedSince: 1 }] });
    types(org, 2, { Phone: '+33 6 99 99 99 99', FirstName: 'Typed' });
    org.refuse.clear();
    expect(await resumed()).toMatchObject({ status: 'success', objects: [{ changedSince: 1 }] });

    expect(await restored()).toMatchObject({ changedSince: { latest: 1 } });
    expect(org.row(idOf(2))).toMatchObject({
      ...{ Phone: '+33 6 99 99 99 99', FirstName: 'Typed', LastName: 'Last2' },
    });
  });

  it('counts none and says nothing when nobody changed anything', async () => {
    const org = orgOf(3);
    org.refuse.set(idOf(2), 'This contact is locked.');
    await processOver().send('dataops:anonymize', MASK, 'run-1');
    org.refuse.clear();
    org.row(idOf(2))!.LastModifiedDate = orgStamp(Date.now());

    const masked = await resumed();
    expect(masked).toMatchObject({ status: 'success' });
    expect((masked.objects as object[])[0]).not.toHaveProperty('changedSince');
    expect(masked.message).not.toContain('changed since');
    expect(await restored()).not.toHaveProperty('changedSince');
  });

  it('keeps it on a host that keeps no file of its backups', async () => {
    const org = orgOf(3);
    const host = { files: false };
    org.refuse.set(idOf(2), 'This contact is locked.');
    const first = await processOver(host).send('dataops:anonymize', MASK, 'run-1');
    expect(first).toMatchObject({ status: 'partial', recordsNotMasked: 1 });
    org.refuse.clear();
    types(org, 2, TYPED);
    expect(await resumed(host)).toMatchObject({ objects: [{ changedSince: 1 }] });
    await restored('run-1-snapshot', host);
    expect(org.row(idOf(2))).toMatchObject({ ...TYPED, FirstName: 'First2' });
  });

  it('keeps what was typed between the read of the snapshot and that of the page, in one run', async () => {
    let reads = 0;
    const org: SlicedOrg = orgOf(3, {
      beforeQuery: (soql) => {
        if (!/^SELECT Id, .* FROM Contact\b/.test(soql)) return;
        reads += 1;
        if (reads === 2) types(org, 3, TYPED);
      },
    });
    const masked = await processOver().send('dataops:anonymize', MASK, 'run-1');
    expect(masked).toMatchObject({ status: 'success', objects: [{ changedSince: 1 }] });
    await restored();
    expect(org.row(idOf(3))).toMatchObject({ ...TYPED, FirstName: 'First3' });
  });

  describe('in an org that runs a trigger on the records', () => {
    beforeEach(() => {
      runs = automation(true);
    });

    /** A masking stopped with one record left, `typed` run ten minutes later, taken up after twenty. */
    async function takenUpAfter(typed: (org: SlicedOrg) => void, at = minutes(10)) {
      const org = orgOf(3);
      org.refuse.set(idOf(2), 'This contact is locked.');
      const first = await processOver().send('dataops:anonymize', MASK, 'run-1');
      expect(first).toMatchObject({ status: 'partial', recordsNotMasked: 1 });
      org.refuse.clear();
      vi.setSystemTime(at);
      typed(org);
      vi.setSystemTime(minutes(20));
      const masked = await resumed();
      return { org, masked };
    }

    it.each([
      ['the user the run writes as', RUN_USER],
      ['someone else', COLLEAGUE],
    ])('gives back what %s typed between the two', async (_who, by) => {
      const { org, masked } = await takenUpAfter((held) => types(held, 2, TYPED, by));
      expect(masked).toMatchObject({ objects: [{ changedSince: 1 }] });
      await restored();
      expect(org.row(idOf(2))).toMatchObject({ ...TYPED, FirstName: 'First2' });
    });

    it('gives the first value back, and says the other is kept, when the trigger may have written it', async () => {
      const { org, masked } = await takenUpAfter((held) => types(held, 2, TYPED), minutes(0));
      expect(masked).toMatchObject({ objects: [{ changedUnsure: 1 }] });
      expect((masked.objects as object[])[0]).not.toHaveProperty('changedSince');
      expect(masked.message).toContain('nothing tells whether someone typed them');

      const back = await restored();
      expect(back).toMatchObject({ changedSince: { latest: 0, unsure: 1 } });
      expect(back.message).toContain('an export of the backup shows the others');
      expect(org.row(idOf(2))).toMatchObject({ Phone: '+33 1 00 00 02', FirstName: 'First2' });
    });
  });

  it('gives the first value back when another masking of the records wrote the one it finds', async () => {
    const org = orgOf(3);
    org.refuse.set(idOf(2), 'This contact is locked.');
    await processOver().send('dataops:anonymize', MASK, 'run-1');
    org.refuse.clear();
    new AnonymizationTemplateStore(config).save({
      ...{ id: 'tpl-phones', name: 'Phones', description: '', complianceFramework: 'custom' },
      rules: [
        {
          fieldPattern: 'Contact.Phone',
          ruleType: 'mask',
          description: '',
          config: { maskKeepLast: 2 },
        },
      ],
      saved: true,
      createdAt: '2026-11-01T10:00:00.000Z',
    });
    const other = { ...MASK, templateId: 'tpl-phones' };
    vi.setSystemTime(minutes(5));
    const between = await processOver().send('dataops:anonymize', other, 'run-other');
    expect(between).toMatchObject({ status: 'success' });

    expect(await resumed()).toMatchObject({ objects: [{ changedUnsure: 1 }] });
    await restored();
    expect(org.row(idOf(2))).toMatchObject({ FirstName: 'First2', Phone: '+33 1 00 00 02' });
  });

  it('writes nothing over a value it could not keep', async () => {
    const org = orgOf(3);
    org.refuse.set(idOf(2), 'This contact is locked.');
    await processOver().send('dataops:anonymize', MASK, 'run-1');
    org.refuse.clear();
    types(org, 2, TYPED);
    const refusing = vi
      .spyOn(BackupRecordStore.prototype, 'keepSince')
      .mockRejectedValue(new Error('ENOSPC: no space left on device'));
    const masked = await resumed();
    refusing.mockRestore();
    expect(masked.message).toContain('could not be kept (ENOSPC: no space left on device)');
    expect(org.row(idOf(2))).toMatchObject({ ...TYPED, FirstName: 'First2' });

    expect(await resumed()).toMatchObject({ status: 'success', objects: [{ changedSince: 1 }] });
  });

  describe('of a masking in slices', () => {
    const SLICES = { ...MASK, slices: true };

    it('gives back what was typed on the records it left: past where it stopped, refused, in a field empty then', async () => {
      const org = orgOf(450, losing(2));
      org.refuse.set(idOf(5), 'This contact is locked.');
      org.row(idOf(441))!.Phone = null;
      const first = await processOver().send('dataops:anonymize', SLICES, 'run-1');
      expect(first).toMatchObject({ maskingStopped: { resume: { id: 'run-1', slices: true } } });
      org.refuse.clear();
      types(org, 5, TYPED);
      types(org, 300, TYPED);
      types(org, 440, TYPED);
      types(org, 441, TYPED);

      const masked = await resumed({ slices: true });
      expect(masked).toMatchObject({ status: 'success', objects: [{ changedSince: 4 }] });
      expect(masked.message).toContain('had changed since the snapshots of set run-1 read them');
      const typed = [5, 300, 440, 441];
      for (const n of typed) expect(org.row(idOf(n))?.Phone).not.toBe(TYPED.Phone);

      expect(await restored('run-1')).toMatchObject({ changedSince: { latest: 4 } });
      for (const n of typed) {
        expect(org.row(idOf(n))).toMatchObject({ ...TYPED, FirstName: `First${n}` });
      }
      expect(org.row(idOf(301))).toMatchObject({ FirstName: 'First301', Phone: '+33 1 00 00 01' });
    });
  });
});
