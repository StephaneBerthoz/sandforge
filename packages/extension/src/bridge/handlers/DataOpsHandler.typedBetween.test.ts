import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
import { followInFeed } from '../../test/followedOrg.js';
import { orgStamp } from '../../test/memoryRemovalOrg.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { asOneOrg, SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';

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
  async function resumed(
    options: { files?: boolean; slices?: boolean } = {},
    objects = MASK.objects,
    templateId = MASK.templateId,
  ) {
    const { send } = processOver(options);
    const { orgId } = MASK;
    const coverage = await send('dataops:anonymize:coverage', { orgId, templateId, objects });
    const resumeFrom = (coverage.checkpoint as { id: string } | undefined)?.id;
    expect(coverage).toMatchObject({ checkpoint: { id: 'run-1' } });
    // A resume of whole objects takes no snapshot again.
    const more = options.slices ? { slices: true, snapshot: true } : { snapshot: undefined };
    return send(
      'dataops:anonymize',
      { ...MASK, templateId, objects, ...more, resumeFrom },
      'run-2',
    );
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

  it.each([
    {
      case: 'the org refuses the record',
      refused: { message: 'This contact is locked.' },
      set: undefined,
      says: { status: 'partial', totalFailed: 1 },
    },
    {
      case: 'the org no longer takes the number',
      refused: { statusCode: 'INVALID_PHONE', message: 'invalid phone', fields: ['Phone'] },
      set: undefined,
      says: { status: 'partial', valuesRefused: { total: 1 } },
    },
    {
      case: 'the automation of the org sets another number',
      refused: undefined,
      set: '+33 1 99 99 99 99',
      says: { status: 'partial', notHeld: { total: 1 } },
    },
  ])(
    'does not count, nor say it holds what it held last, a record the restore did not give it to: $case',
    async ({ refused, set, says }) => {
      let restoring = false;
      const org: SlicedOrg = orgOf(3, {
        refuses: ({ Phone }) => (restoring && Phone === TYPED.Phone ? refused : undefined),
        afterUpdate: () => {
          if (restoring && set) org.row(idOf(2))!.Phone = set;
        },
      });
      org.refuse.set(idOf(2), 'This contact is locked.');
      await processOver().send('dataops:anonymize', MASK, 'run-1');
      org.refuse.clear();
      types(org, 2, TYPED);
      expect(await resumed()).toMatchObject({ objects: [{ changedSince: 1 }] });

      restoring = true;
      const back = await restored();
      expect(org.row(idOf(2))?.Phone).not.toBe(TYPED.Phone);
      expect(back).toMatchObject(says);
      expect(back).not.toHaveProperty('changedSince');
      expect(back.message).not.toMatch(/had changed between the snapshot|held last/);
    },
  );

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

    /** What a trigger can write of a masked record on another: a value that shows it was masked, or one like any other. */
    const COPIED: ReadonlyArray<[string, (org: SlicedOrg) => Record<string, unknown>]> = [
      ['a phone under its stars', () => ({ Phone: '**********0 01' })],
      [
        'a city the run had sent, put in capitals',
        (org) => ({ MailingCity: String(org.row(idOf(1))?.MailingCity).toUpperCase() }),
      ],
    ];
    it.each(
      COPIED.flatMap(([what, copy]) => [
        { what, copy, theirs: 'a field the run does not mask', typed: {} },
        { what, copy, theirs: 'a last name', typed: { LastName: 'Typed' } },
      ]),
    )(
      'gives the first value back of $what, once a colleague changed $theirs on the record',
      async ({ copy, typed }) => {
        const { org, masked } = await takenUpAfter((held) => {
          types(held, 2, copy(held));
          types(held, 2, typed, COLLEAGUE);
        });
        const [said] = masked.objects as object[];
        expect(said).toMatchObject({ changedUnsure: 1 });
        const theirs = Object.keys(typed).length > 0;
        if (theirs) expect(said).toMatchObject({ changedSince: 1 });
        else expect(said).not.toHaveProperty('changedSince');

        const back = await restored();
        expect(back).toMatchObject({ changedSince: { latest: theirs ? 1 : 0, unsure: 1 } });
        expect(org.row(idOf(2))).toMatchObject({
          ...{ Phone: '+33 1 00 00 02', MailingCity: 'Example City', FirstName: 'First2' },
          ...{ LastName: 'Last2', ...typed },
        });
      },
    );

    it('gives the first value back of what the trigger wrote before the page was read, in one run', async () => {
      let reads = 0;
      const org: SlicedOrg = orgOf(3, {
        beforeQuery: (soql) => {
          if (!/^SELECT Id, .* FROM Contact\b/.test(soql)) return;
          reads += 1;
          if (reads !== 2) return;
          types(org, 2, { Phone: '***********99' });
          types(org, 2, {}, COLLEAGUE);
        },
      });
      const masked = await processOver().send('dataops:anonymize', MASK, 'run-1');
      expect(masked).toMatchObject({ status: 'success', objects: [{ changedUnsure: 1 }] });
      expect((masked.objects as object[])[0]).not.toHaveProperty('changedSince');
      await restored();
      expect(org.row(idOf(2))).toMatchObject({ Phone: '+33 1 00 00 02', FirstName: 'First2' });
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

  describe('while a masking writes', () => {
    const FIRST = 'Call Ottoline Vance back on Monday';
    const REWRITTEN = 'Ottoline Vance agreed, see her on Tuesday';

    /** Three contacts, the second with a text to redact, which someone changes as the first update leaves. */
    function changedOnTheWay(values?: Record<string, unknown>, by = COLLEAGUE): SlicedOrg {
      new AnonymizationTemplateStore(config).save({
        ...{ id: 'tpl-notes', name: 'Notes', description: '', complianceFramework: 'custom' },
        rules: [
          { fieldPattern: 'Contact.Description', ruleType: 'redact', description: '', config: {} },
          { fieldPattern: 'Contact.FirstName', ruleType: 'fake', description: '', config: {} },
          { fieldPattern: 'Contact.LastName', ruleType: 'fake', description: '', config: {} },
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
      const rows = [1, 2, 3].map((n) => ({ ...contact(n), Description: null as string | null }));
      Object.assign(rows[1], { FirstName: 'Ottoline', LastName: 'Vance', Description: FIRST });
      const fields = [...FIELDS, 'Description'];
      const org = new SlicedOrg(rows, {
        ...{ fields, types: { Description: 'textarea', Phone: 'phone' }, runUser: RUN_USER },
      });
      const { connection } = org;
      const send = connection.request as (call: { url: string }) => Promise<unknown>;
      let gone = false;
      connection.request = async (call: { url: string }) => {
        if (values && !gone && call.url.endsWith('/composite/sobjects')) {
          gone = true;
          types(org, 2, values, by);
        }
        return send(call);
      };
      vi.mocked(getJsforceConnection).mockResolvedValue(connection as never);
      return org;
    }

    const NOTES = { ...MASK, templateId: 'tpl-notes' };

    it.each([
      ['whole objects', {}, 'run-1-snapshot'],
      ['slices', { slices: true }, 'run-1'],
    ])(
      'gives back the text someone rewrote on the way, of a masking in %s, and says one changed',
      async (_how, more, back) => {
        const org = changedOnTheWay({ Description: REWRITTEN });
        const masked = await processOver().send(
          'dataops:anonymize',
          { ...NOTES, ...more },
          'run-1',
        );
        expect(masked).toMatchObject({ status: 'success', objects: [{ changedSince: 1 }] });
        expect(masked.message).toContain('1 record(s) had changed since');
        expect(org.row(idOf(2))?.Description).toMatch(/ agreed, see her on Tuesday$/);
        expect(org.row(idOf(2))?.Description).not.toContain('Vance');

        const given = await restored(back);
        expect(org.row(idOf(2))).toMatchObject({
          ...{ Description: REWRITTEN, Phone: '+33 1 00 00 02' },
        });
        expect(given).toMatchObject({ status: 'success', changedSince: { latest: 1 } });
      },
    );

    it('writes in a text the number the org took, once it refused the one of the template', async () => {
      const org = changedOnTheWay();
      Object.assign(org.row(idOf(2))!, { Description: 'Call +33 1 00 00 02, or +33.1.00.00.02.' });
      org.notTaken.set('Phone', {
        value: '************02',
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message: 'Phone: write it as a number.',
      });
      const masked = await processOver().send('dataops:anonymize', NOTES, 'run-1');
      expect(masked).toMatchObject({ status: 'success', recordsProcessed: 3 });
      const { Phone, Description } = org.row(idOf(2))!;
      expect(Phone).toMatch(/^\+3363998\d{4}$/);
      expect(Description).toBe(`Call ${String(Phone)}, or ${String(Phone)}.`);
    });

    describe('the records of an object the org follows in their feed, whose texts go in a call of their own', () => {
      const WRITTEN = 'Write to person2@example.com first.';

      /** What the org says of a phone with a star, `afterItsText` run first. */
      const noStar =
        (afterItsText?: (org: SlicedOrg) => void) =>
        (org: SlicedOrg, { Phone }: Record<string, unknown>): string | undefined => {
          if (typeof Phone !== 'string' || !Phone.includes('*')) return undefined;
          afterItsText?.(org);
          return 'Phone: write it as a number.';
        };

      /** The three contacts, with an address in the text of the second, and a validation rule. */
      function followed(
        invalid: (org: SlicedOrg, row: Record<string, unknown>) => string | undefined,
      ) {
        const org = changedOnTheWay();
        Object.assign(org.row(idOf(2))!, { Description: WRITTEN });
        const { connection } = org;
        followInFeed(connection as never, {
          ...{ objectApiName: 'Contact', fields: ['Description', 'Phone'] },
          recordOf: (id) => org.row(id),
          invalid: (row) => invalid(org, row),
        });
        vi.mocked(getJsforceConnection).mockResolvedValue(connection as never);
        return org;
      }

      it.each([
        ['nothing', false],
        ['a trigger', true],
      ])(
        'takes for nobody\u2019s the text it wrote itself, read again once a phone was refused: the org runs %s',
        async (_what, trigger) => {
          runs = automation(trigger);
          const org = followed(noStar());
          const masked = await processOver().send('dataops:anonymize', NOTES, 'run-1');
          expect(masked).toMatchObject({ status: 'success', recordsProcessed: 3 });
          expect(org.row(idOf(2))?.Description).not.toContain('person2@example.com');
          const [said] = masked.objects as object[];
          expect(said).not.toHaveProperty('changedSince');
          expect(said).not.toHaveProperty('changedUnsure');

          const given = await restored();
          expect(given).not.toHaveProperty('changedSince');
          expect(org.row(idOf(2))).toMatchObject({
            ...{ Description: WRITTEN, Phone: '+33 1 00 00 02', FirstName: 'Ottoline' },
          });
        },
      );

      it('writes in the text the number the org took, over the one it had written there first', async () => {
        const org = followed(noStar());
        Object.assign(org.row(idOf(2))!, { Description: 'Call +33 1 00 00 02 first.' });
        const masked = await processOver().send('dataops:anonymize', NOTES, 'run-1');
        expect(masked).toMatchObject({ status: 'success', recordsProcessed: 3 });
        const { Phone, Description } = org.row(idOf(2))!;
        expect(Phone).toMatch(/^\+3363998\d{4}$/);
        expect(Description).toBe(`Call ${String(Phone)} first.`);

        await restored();
        expect(org.row(idOf(2))).toMatchObject({
          ...{ Description: 'Call +33 1 00 00 02 first.', Phone: '+33 1 00 00 02' },
        });
      });

      it('gives back the text a colleague put over the one it had written, before the phone went again', async () => {
        let typed = false;
        const org = followed(
          noStar((held) => {
            if (typed) return;
            typed = true;
            types(held, 2, { Description: REWRITTEN }, COLLEAGUE);
          }),
        );
        const masked = await processOver().send('dataops:anonymize', NOTES, 'run-1');
        expect(masked).toMatchObject({ status: 'success', objects: [{ changedSince: 1 }] });
        expect(org.row(idOf(2))?.Description).not.toContain('Vance');

        expect(await restored()).toMatchObject({ changedSince: { latest: 1 } });
        expect(org.row(idOf(2))).toMatchObject({
          ...{ Description: REWRITTEN, Phone: '+33 1 00 00 02' },
        });
      });
    });

    it.each([
      ['this version', true, undefined],
      ['an earlier version, which kept nothing of what it had sent', false, 1],
    ])(
      'gives back the first text of a record whose text alone went before the masking stopped, by %s',
      async (_which, kept, changedUnsure) => {
        const org = changedOnTheWay();
        Object.assign(org.row(idOf(2))!, { Description: 'Write to person2@example.com first.' });
        const { connection } = org;
        let locked = true;
        followInFeed(connection as never, {
          ...{ objectApiName: 'Contact', fields: ['Description', 'Phone'] },
          recordOf: (id) => org.row(id),
          invalid: (row) =>
            locked && row.Id === idOf(2) && 'LastName' in row ? 'This name is locked.' : undefined,
        });
        vi.mocked(getJsforceConnection).mockResolvedValue(connection as never);
        const first = await processOver().send('dataops:anonymize', NOTES, 'run-1');
        expect(first).toMatchObject({
          ...{ status: 'partial', objects: [{ textsAlone: { records: 1 } }] },
        });
        const backups = path.join(folder, 'backups');
        const lines = readdirSync(backups).filter((name) => name.includes('_since_Contact'));
        expect(lines).toHaveLength(1);
        if (!kept) rmSync(path.join(backups, lines[0]));

        locked = false;
        const masked = await resumed({}, MASK.objects, 'tpl-notes');
        expect(masked).toMatchObject({ status: 'success' });
        const [said] = masked.objects as Array<Record<string, unknown>>;
        expect(said).not.toHaveProperty('changedSince');
        expect(said.changedUnsure).toBe(changedUnsure);

        await restored();
        expect(org.row(idOf(2))).toMatchObject({
          ...{ Description: 'Write to person2@example.com first.', LastName: 'Vance' },
        });
      },
    );

    it('keeps it in doubt, and says so, when the org may have written it for the user of the run', async () => {
      runs = automation(true);
      const org = changedOnTheWay({ Description: REWRITTEN }, RUN_USER);
      const masked = await processOver().send('dataops:anonymize', NOTES, 'run-1');
      expect(masked).toMatchObject({ status: 'success', objects: [{ changedUnsure: 1 }] });
      expect(masked.message).toContain('nothing tells whether someone typed them');

      const given = await restored();
      expect(given).toMatchObject({ changedSince: { latest: 0, unsure: 1 } });
      expect(org.row(idOf(2))?.Description).toBe(FIRST);
    });
  });

  describe('of a masking in slices', () => {
    const SLICES = { ...MASK, slices: true };

    it('gives back what was typed on a record of the slice while the ones before it were masked', async () => {
      let typed = false;
      const org: SlicedOrg = orgOf(2_050, {
        afterUpdate: () => {
          if (!typed) types(org, 2_040, TYPED, COLLEAGUE);
          typed = true;
        },
      });
      const masked = await processOver().send('dataops:anonymize', SLICES, 'run-1');
      expect(masked).toMatchObject({
        ...{ status: 'success', objects: [{ processed: 2_050, changedSince: 1 }] },
      });
      expect(org.row(idOf(2_040))?.Phone).not.toBe(TYPED.Phone);

      expect(await restored('run-1')).toMatchObject({ changedSince: { latest: 1 } });
      expect(org.row(idOf(2_040))).toMatchObject({ ...TYPED, FirstName: 'First2040' });
    });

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

  describe('of person accounts, masked as contacts and as accounts', () => {
    /** The fields of a contact, by the name its person account has them under. */
    const SHARED: Record<string, string> = {
      ...{ FirstName: 'FirstName', LastName: 'LastName', Phone: 'Phone', Email: 'PersonEmail' },
      ...{ MailingStreet: 'PersonMailingStreet', MailingCity: 'PersonMailingCity' },
      MailingPostalCode: 'PersonMailingPostalCode',
      ...{ LastModifiedDate: 'LastModifiedDate', LastModifiedById: 'LastModifiedById' },
    };
    const PEOPLE = { ...MASK, objects: ['Account', 'Contact'] };
    const accountId = (n: number): string => idOf(n).replace(/^003/, '001');

    /** An org of `count` people, one value behind the two names of each field. */
    function people(
      count: number,
      options: {
        accounts?: ConstructorParameters<typeof SlicedOrg>[1];
        contacts?: ConstructorParameters<typeof SlicedOrg>[1];
      } = {},
    ) {
      const rows = Array.from({ length: count }, (_, i) => contact(i + 1));
      const accounts = new SlicedOrg(
        rows.map((row, i) => ({
          ...{ Id: accountId(i + 1), Name: `First${i + 1} Last${i + 1}` },
          ...{ IsPersonAccount: true, PersonContactId: row.Id, BillingStreet: `${i + 1} quai` },
          CreatedDate: LONG_AGO,
          ...Object.fromEntries(Object.entries(SHARED).map(([of, on]) => [on, row[of]])),
        })),
        {
          objectApiName: 'Account',
          fields: [
            ...['Id', 'Name', 'IsPersonAccount', 'PersonContactId', 'BillingStreet', 'CreatedDate'],
            ...Object.values(SHARED),
          ],
          ...{ runUser: RUN_USER, ...options.accounts },
        },
      );
      const contacts = new SlicedOrg(rows, {
        ...{ fields: FIELDS, runUser: RUN_USER, ...options.contacts },
      });
      contacts.rows.forEach((row, i) => {
        for (const [of, on] of Object.entries(SHARED)) {
          Object.defineProperty(row, of, {
            enumerable: true,
            get: () => accounts.rows[i][on],
            set: (value: unknown) => {
              accounts.rows[i][on] = value;
            },
          });
        }
      });
      vi.mocked(getJsforceConnection).mockResolvedValue(asOneOrg([contacts, accounts]) as never);
      const values = (n: number) =>
        Object.fromEntries(
          Object.entries(accounts.rows[n - 1]).filter(([field]) => !/^LastModified/.test(field)),
        );
      const before = accounts.rows.map((_, i) => values(i + 1));
      return { contacts, accounts, values, before };
    }

    /** Neither object says that someone changed anything. */
    const saysNothing = (masked: Record<string, unknown>): void => {
      for (const object of masked.objects as object[]) {
        expect(object).not.toHaveProperty('changedSince');
        expect(object).not.toHaveProperty('changedUnsure');
      }
    };

    it.each([
      ['whole objects', {}, 'run-1-snapshot', false],
      ['whole objects, a trigger on the contacts', {}, 'run-1-snapshot', true],
      ['slices', { slices: true }, 'run-1', false],
    ])(
      'takes for nobody\u2019s what masking the contacts put on the accounts: %s',
      async (_how, more, back, trigger) => {
        runs = automation(trigger);
        const { values, before } = people(3);
        const masked = await processOver().send(
          'dataops:anonymize',
          { ...PEOPLE, ...more },
          'run-1',
        );
        expect(masked).toMatchObject({ status: 'success', recordsProcessed: 6 });
        saysNothing(masked);
        expect(values(2)).not.toMatchObject({ PersonEmail: 'person2@example.com' });
        expect(values(2)).not.toMatchObject({ BillingStreet: '2 quai' });

        const given = await restored(back);
        expect(given).toMatchObject({ status: 'success' });
        expect(given).not.toHaveProperty('changedSince');
        expect([1, 2, 3].map(values)).toEqual(before);
      },
    );

    it.each([
      ['whole objects', {}, 'run-1-snapshot'],
      ['slices', { slices: true }, 'run-1'],
    ])(
      'gives back what a colleague typed on an account between its two maskings: %s',
      async (_how, more, back) => {
        let typed = false;
        const { accounts, values, before } = people(3, {
          contacts: {
            afterUpdate: () => {
              if (typed) return;
              typed = true;
              Object.assign(accounts.rows[1], {
                ...{ PersonEmail: 'typed2@example.com', LastModifiedById: COLLEAGUE },
                LastModifiedDate: orgStamp(Date.now()),
              });
            },
          },
        });
        const masked = await processOver().send(
          'dataops:anonymize',
          { ...PEOPLE, ...more },
          'run-1',
        );
        expect(masked).toMatchObject({ status: 'success' });
        expect(JSON.stringify(masked.objects)).toContain('"changedSince":1');
        expect(values(2)).not.toMatchObject({ PersonEmail: 'typed2@example.com' });

        expect(await restored(back)).toMatchObject({ status: 'success' });
        expect(values(2)).toEqual({ ...before[1], PersonEmail: 'typed2@example.com' });
        expect(values(3)).toEqual(before[2]);
      },
    );

    it('gives the first values back over a run an earlier version stopped, which kept nothing of its contacts', async () => {
      const { values, before } = people(450, { accounts: losing(2) });
      await processOver().send('dataops:anonymize', PEOPLE, 'run-1');
      const backups = path.join(folder, 'backups');
      const kept = readdirSync(backups).filter((name) => name.includes('_since_Contact'));
      expect(kept).toHaveLength(1);
      for (const name of kept) rmSync(path.join(backups, name));
      vi.setSystemTime(minutes(20));

      const masked = await resumed({}, PEOPLE.objects);
      expect(JSON.stringify(masked.objects)).toMatch(/"changedUnsure":\d+/);
      expect(JSON.stringify(masked.objects)).not.toContain('"changedSince"');
      expect(await restored()).toMatchObject({ status: 'success' });
      for (const n of [1, 201, 450]) expect(values(n)).toEqual(before[n - 1]);
    });

    it('gives back what was typed on a contact before its page was read, over the first value of its account', async () => {
      let reads = 0;
      const org = people(3, {
        contacts: {
          beforeQuery: (soql) => {
            if (!/^SELECT Id, .* FROM Contact\b/.test(soql)) return;
            reads += 1;
            if (reads === 2) types(org.contacts, 3, TYPED, COLLEAGUE);
          },
        },
      });
      const { values, before } = org;
      const masked = await processOver().send('dataops:anonymize', PEOPLE, 'run-1');
      expect(JSON.stringify(masked.objects)).toContain('"changedSince":1');

      expect(await restored()).toMatchObject({ changedSince: { latest: 1 } });
      expect(values(3)).toEqual({ ...before[2], ...TYPED });
      expect(values(1)).toEqual(before[0]);
    });

    it.each([
      ['whole objects', {}, 'run-1-snapshot'],
      ['slices', { slices: true }, 'run-1'],
    ])(
      'gives back what was typed on the person it left between the two: %s',
      async (_how, more, back) => {
        const { accounts, values, before } = people(450, { accounts: losing(2) });
        const first = await processOver().send(
          'dataops:anonymize',
          { ...PEOPLE, ...more },
          'run-1',
        );
        expect(first).toMatchObject({ maskingStopped: { resume: { id: 'run-1' } } });
        vi.setSystemTime(minutes(10));
        for (const n of [300, 440]) {
          Object.assign(accounts.rows[n - 1], {
            ...{ Phone: TYPED.Phone, LastModifiedById: RUN_USER },
            LastModifiedDate: orgStamp(Date.now()),
          });
        }
        vi.setSystemTime(minutes(20));
        const masked = await resumed({ slices: 'slices' in more }, PEOPLE.objects);
        expect(masked).toMatchObject({ status: 'success' });
        expect(JSON.stringify(masked.objects)).toContain('"changedSince":2');
        expect(values(440)).not.toMatchObject(TYPED);

        expect(await restored(back)).toMatchObject({ status: 'success' });
        for (const n of [300, 440]) expect(values(n)).toEqual({ ...before[n - 1], ...TYPED });
        for (const n of [1, 299, 450]) expect(values(n)).toEqual(before[n - 1]);
      },
    );

    it.each([
      ['whole objects', {}, 'run-1-snapshot'],
      ['slices', { slices: true }, 'run-1'],
    ])(
      'gives the first values back of a contact tried again once its account was masked: %s',
      async (_how, more, back) => {
        const { contacts, values, before } = people(3);
        contacts.refuse.set(idOf(2), 'This contact is locked.');
        const first = await processOver().send(
          'dataops:anonymize',
          { ...PEOPLE, ...more },
          'run-1',
        );
        expect(first).toMatchObject({ status: 'partial', recordsNotMasked: 1 });
        saysNothing(first);
        contacts.refuse.clear();
        vi.setSystemTime(minutes(20));
        const masked = await resumed({ slices: 'slices' in more }, PEOPLE.objects);
        expect(masked).toMatchObject({ status: 'success' });
        saysNothing(masked);

        expect(await restored(back)).toMatchObject({ status: 'success' });
        expect([1, 2, 3].map(values)).toEqual(before);
      },
    );
  });
});
