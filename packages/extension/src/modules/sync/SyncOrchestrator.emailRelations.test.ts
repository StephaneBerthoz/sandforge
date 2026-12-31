import { describe, expect, it } from 'vitest';
import type { SyncConfig, SyncObjectConfig, SyncWriteCheck } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync } from './DataSync.js';
import { ConflictResolver } from './ConflictResolver.js';
import { SyncConfigStore } from './SyncConfigStore.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import {
  syncWriteGate,
  type SyncCountedWrite,
  type SyncWriteGate,
  type SyncWriteMeasures,
} from './SyncRunGate.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { EmailTarget, type Inserted, RefusingInvalid, OWN_SENDER } from '../../test/emailTarget.js';
import { selectRows } from '../../test/fakeSoql.js';

const CASE = '500000000000001AAA';
const EMAIL = '02s000000000001AAA';
const KIM = '003000000000001AAA';
/** A contact outside the run, and a user, neither of whom the target holds. */
const LEE = '003000000000002AAA';
const SENDER = '005000000000001AAA';

type Row = Record<string, unknown>;

const field = (name: string, type = 'string', referenceTo?: string[]) => ({
  name,
  type,
  createable: true,
  updateable: name !== 'RelationAddress',
  nillable: true,
  ...(referenceTo ? { referenceTo } : {}),
});

const DESCRIBES: Record<string, TargetWriteFields> = {
  Account: targetWriteFieldsOf({
    name: 'Account',
    fields: [
      field('LastName'),
      field('PersonEmail', 'email'),
      { ...field('IsPersonAccount', 'boolean'), createable: false, updateable: false },
      {
        ...field('PersonContactId', 'reference', ['Contact']),
        createable: false,
        updateable: false,
      },
    ],
  }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    fields: [field('LastName'), field('Email', 'email')],
  }),
  Case: targetWriteFieldsOf({ name: 'Case', fields: [field('Subject')] }),
  EmailMessage: targetWriteFieldsOf({
    name: 'EmailMessage',
    fields: [
      field('Subject'),
      field('FromAddress', 'email'),
      field('ValidatedFromAddress', 'picklist'),
      field('ToAddress'),
      field('CcAddress'),
      field('ParentId', 'reference', ['Case']),
    ],
  }),
  EmailMessageRelation: targetWriteFieldsOf({
    name: 'EmailMessageRelation',
    fields: [
      field('EmailMessageId', 'reference', ['EmailMessage']),
      field('RelationId', 'reference', ['Contact', 'Lead', 'User']),
      field('RelationType', 'picklist'),
      field('RelationAddress'),
    ],
  }),
};

const relation = (n: number, type: string, to: string | null, address: string): Row => ({
  Id: `0CZ00000000000${n}AAA`,
  EmailMessageId: EMAIL,
  RelationType: type,
  RelationId: to,
  RelationAddress: address,
});

const sourceRows = (): Record<string, Row[]> => ({
  Contact: [{ Id: KIM, LastName: 'Kim', Email: 'kim@example.com' }],
  Case: [{ Id: CASE, Subject: 'Broken' }],
  EmailMessage: [
    {
      Id: EMAIL,
      Subject: 'Re: broken',
      FromAddress: OWN_SENDER,
      ValidatedFromAddress: OWN_SENDER,
      ToAddress: 'kim@example.com',
      CcAddress: 'lee@example.com',
      ParentId: CASE,
    },
  ],
  EmailMessageRelation: [
    relation(1, 'FromAddress', SENDER, 'help@example.com'),
    relation(2, 'ToAddress', KIM, 'kim@example.com'),
    relation(3, 'CcAddress', null, 'lee@example.com'),
  ],
});

const objectConfig = (
  objectApiName: string,
  insertOrder: number,
  over: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
  ...over,
});

/** The relations listed before what they name: the run orders them itself. */
const CONFIG: SyncConfig = {
  id: 'config-emails',
  name: 'Cases and their emails',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    objectConfig('EmailMessageRelation', 0),
    objectConfig('EmailMessage', 1),
    objectConfig('Case', 2),
    objectConfig('Contact', 3),
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function orchestrator(
  target: EmailTarget,
  rows = sourceRows(),
  extra: Partial<SyncOrchestratorDeps> = {},
): SyncOrchestrator {
  const unused = async () => [];
  const describeTargetFields =
    extra.describeTargetFields ?? (async (object: string) => DESCRIBES[object]);
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: async (object, records) => target.insert(object, records),
      update: async (object, records) => target.update(object, records),
      upsert: unused,
      delete: unused,
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, config) =>
      (rows[config.objectApiName] ?? []).map((row) => ({ ...row })),
    queryTarget: async () => [],
    queryTargetRows: async (soql) => target.query(soql),
    describeTargetFields,
    findInTarget: async () => new Map(),
    ...extra,
  });
}

/** A ConfigStore holding JSON copies in memory, as the file-backed one does. */
function memoryConfigStore(): ConfigStore {
  const data = new Map<string, { value: string; category: string }>();
  return {
    get: (key: string) => {
      const entry = data.get(key);
      return entry ? JSON.parse(entry.value) : undefined;
    },
    set: (key: string, value: unknown, category = 'general') => {
      data.set(key, { value: JSON.stringify(value), category });
    },
    getByCategory: (category: string) =>
      Object.fromEntries(
        [...data]
          .filter(([, entry]) => entry.category === category)
          .map(([key, entry]) => [key, JSON.parse(entry.value)]),
      ),
  } as unknown as ConfigStore;
}

const LEFT =
  "1 email relation left out: the platform writes them itself, from the email's addresses";
const UNTIED =
  '1 email relation tied to nobody: no match was found in the target for the contact, lead or user named, ' +
  "and the platform writes it, from the email's addresses";
const NOT_WRITTEN =
  '1 email relation not written: its email in the target does not hold its address, and ' +
  'Salesforce takes no new one on an email already saved — the address was left out of the run or ' +
  "of the dataset, the run's user may not read or write it, or the target held that email before; " +
  'put that right, delete that email from the target, then run again';
/** The same of a configuration that reads only what changed: run again as it is, it reads neither. */
const NOT_WRITTEN_BY_A_DELTA =
  `${NOT_WRITTEN} in full, as a delta run reads only what changed: "Run full next time" beside ` +
  'the configuration, or its mode set to full';

describe('SyncOrchestrator — the relations of an email', () => {
  it('ties the email to the contact the run wrote, and says the one it cannot tie', async () => {
    const target = new EmailTarget();

    const result = await orchestrator(target).execute(CONFIG);

    const kim = String(target.tables['Contact'][0]['Id']);
    expect(target.tied()).toEqual([`ToAddress ${kim}`]);
    // The platform's own relation is the one tied: the email holds no more than its addresses.
    expect(target.tables['EmailMessageRelation']).toHaveLength(3);
    expect(target.sent['EmailMessageRelation']).toHaveLength(1);
    const relations = result.objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');
    expect(relations).toMatchObject({ success: 1, failed: 0, skipped: 2 });
    expect(relations?.errors).toEqual([LEFT, UNTIED]);
    expect(result.status).toBe('success');
  });

  it('writes the email without the copy of its sender, which the platform writes, kept as read or not', async () => {
    for (const keepContactPoints of [false, true]) {
      const target = new EmailTarget();

      const result = await orchestrator(target).execute({ ...CONFIG, keepContactPoints });

      const [sent] = target.sent['EmailMessage'];
      expect(sent['FromAddress']).toBe(keepContactPoints ? OWN_SENDER : `${OWN_SENDER}.invalid`);
      expect(sent).not.toHaveProperty('ValidatedFromAddress');
      expect(target.tables['EmailMessage'][0]['ValidatedFromAddress']).toBe(sent['FromAddress']);
      expect(result.status).toBe('success');
      expect(JSON.stringify(result)).not.toContain('ValidatedFromAddress');
    }
  });

  it('sends the address made unreachable as the email’s is', async () => {
    const target = new EmailTarget();

    await orchestrator(target).execute(CONFIG);

    const [sent] = target.sent['EmailMessageRelation'];
    expect(sent['RelationAddress']).toMatch(/\.invalid$/);
    expect(target.tables['EmailMessage'][0]['ToAddress']).toBe(sent['RelationAddress']);
  });

  it('sends it under the ending the email’s went in with, a rule of the target having refused the first', async () => {
    const target = new RefusingInvalid();

    const result = await orchestrator(target).execute(CONFIG);

    const [sent] = target.sent['EmailMessageRelation'];
    expect(sent['RelationAddress']).toMatch(/\.test$/);
    expect(target.tables['EmailMessage'][0]['ToAddress']).toBe(sent['RelationAddress']);
    // The platform's own relation is the one tied.
    expect(target.tied()).toHaveLength(1);
    expect(target.tables['EmailMessageRelation']).toHaveLength(3);
    expect(result.totalFailed).toBe(0);
  });

  it('ties it to a contact outside the run the target holds under the same id', async () => {
    const target = new EmailTarget();
    target.tables['Contact'].push({ Id: LEE, LastName: 'Lee' });
    const rows = sourceRows();
    rows['EmailMessageRelation'][2]['RelationId'] = LEE;

    const result = await orchestrator(target, rows).execute(CONFIG);

    expect(target.tied()).toContain(`CcAddress ${LEE}`);
    expect(result.totalFailed).toBe(0);
  });

  describe('of an address the email in the target does not hold', () => {
    /** The email copied to Lee, whom the target holds already, with an address or none. */
    const copiedToLee = (address: string | null = 'lee@example.com') => {
      const target = new EmailTarget();
      target.tables['Contact'].push({ Id: LEE, LastName: 'Lee', Email: address });
      const rows = sourceRows();
      rows['EmailMessageRelation'][2] = relation(3, 'CcAddress', LEE, 'lee@example.com');
      return { target, rows };
    };
    /** The relations of the run, and those of the case's email the target holds tied, but Kim's. */
    const relationsOf = (result: Awaited<ReturnType<SyncOrchestrator['execute']>>) =>
      result.objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');
    const withoutCc: SyncConfig = {
      ...CONFIG,
      objects: CONFIG.objects.map((object) =>
        object.objectApiName === 'EmailMessage'
          ? { ...object, excludedFields: ['CcAddress'] }
          : object,
      ),
    };

    it.each([
      ['has one', 'lee@example.com'],
      ['has none', null],
    ])(
      'is not sent, left out of the run, whether its contact %s, and costs the others nothing',
      async (_, address) => {
        const { target, rows } = copiedToLee(address);

        const simulation = await orchestrator(target, rows).simulate(withoutCc);
        const result = await orchestrator(target, rows).execute(withoutCc);

        expect(target.tied()).toEqual([`ToAddress ${String(target.tables['Contact'][1]['Id'])}`]);
        expect(relationsOf(result)).toMatchObject({ success: 1, failed: 0, skipped: 2 });
        expect(relationsOf(result)?.errors).toEqual([UNTIED, NOT_WRITTEN]);
        // Nor does the platform write it: the email's own relations are those of its addresses.
        expect(JSON.stringify(target.tables['EmailMessageRelation'])).not.toContain('lee@');
        expect(result.status).toBe('success');
        // The simulation said so of the emails the run was to send.
        const said = simulation.objects.find((o) => o.objectApiName === 'EmailMessageRelation');
        expect(said).toMatchObject({ insert: 1, refused: 0 });
        expect(said?.notes).toEqual(expect.arrayContaining([UNTIED, NOT_WRITTEN]));

        // The way out it names: the address is left in, the email deleted, and the sync runs again.
        target.tables['EmailMessage'].length = 0;
        target.tables['EmailMessageRelation'].length = 0;
        const again = await orchestrator(target, rows).execute(CONFIG);

        expect(target.tied()).toContain(`CcAddress ${LEE}`);
        expect(JSON.stringify(again.objectResults)).not.toContain('not written');
      },
    );

    it('is not sent where the target does not let the run write it', async () => {
      const { target, rows } = copiedToLee();
      const email = DESCRIBES['EmailMessage'];
      const creatable = new Set([...email.creatable].filter((name) => name !== 'CcAddress'));

      const closed: Parameters<typeof orchestrator>[2] = {
        describeTargetFields: async (object) =>
          object === 'EmailMessage' ? { ...email, creatable } : DESCRIBES[object],
      };
      const simulation = await orchestrator(target, rows, closed).simulate(CONFIG);
      const result = await orchestrator(target, rows, closed).execute(CONFIG);

      expect(target.tables['EmailMessage'][0]).not.toHaveProperty('CcAddress');
      expect(target.tied()).toHaveLength(1);
      expect(relationsOf(result)).toMatchObject({ success: 1, failed: 0 });
      expect(relationsOf(result)?.errors).toContain(NOT_WRITTEN);
      const said = simulation.objects.find((o) => o.objectApiName === 'EmailMessageRelation');
      expect(said).toMatchObject({ insert: 1, refused: 0 });
      expect(said?.notes).toContain(NOT_WRITTEN);
    });
  });

  it('of a delta configuration, is had by the way out it names: the address readable, the email deleted, then a full run', async () => {
    const STAMP = '2026-10-13T09:00:00.000Z';
    const delta: SyncConfig = {
      ...CONFIG,
      mode: 'delta',
      objects: [
        { name: 'Contact', matchKey: ['LastName'] },
        { name: 'Case', matchKey: ['Subject'] },
        { name: 'EmailMessage', matchKey: ['Subject'] },
        {
          name: 'EmailMessageRelation',
          matchKey: ['EmailMessageId', 'RelationType', 'RelationId'],
        },
      ].map(({ name, matchKey }, order) =>
        objectConfig(name, order, { operation: 'upsert', matchKey }),
      ),
    };
    const store = new SyncConfigStore(memoryConfigStore());
    store.save(delta);
    const target = new EmailTarget();
    /** The addresses the user of the run may not read in the source. */
    let hidden: readonly string[] = ['ToAddress'];
    const pass = async () => {
      const { objectResults } = await orchestrator(target, sourceRows(), {
        // Nothing of the source changes: a read of what did gives nothing.
        querySource: async (_org, { objectApiName }, read) =>
          read?.changedSince === undefined
            ? sourceRows()[objectApiName].map((row) =>
                Object.fromEntries(Object.entries(row).filter(([name]) => !hidden.includes(name))),
              )
            : [],
        deltaStore: store.deltaStore(),
        deltaReads: {
          latestModstamp: async () => STAMP,
          deletedRows: async () => ({ records: [], truncated: false }),
          heldInSource: async () => new Set(),
          targetIdsByKey: async () => new Map(),
        },
      }).execute(delta);
      return objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');
    };

    const first = await pass();

    expect(first).toMatchObject({ failed: 0, delta: { read: 'full', reason: 'first_run' } });
    expect(first?.errors).toContain(NOT_WRITTEN_BY_A_DELTA);
    expect(target.tied()).toEqual([]);

    hidden = [];
    target.tables['EmailMessage'].length = 0;
    target.tables['EmailMessageRelation'].length = 0;
    // As it is, it reads neither the email nor its relations again.
    expect((await pass())?.delta).toMatchObject({ read: 'delta', changed: 0 });
    expect(target.tables['EmailMessage']).toEqual([]);

    // What "Run full next time" does.
    store.clearDelta(delta.id);
    const full = await pass();

    expect(target.tied()).toEqual([`ToAddress ${String(target.tables['Contact'][0]['Id'])}`]);
    expect(full).toMatchObject({ failed: 0, delta: { read: 'full', reason: 'reset' } });
    expect(JSON.stringify(full)).not.toContain('not written');
  });

  it('ties it to the contact of a person account the run does not read, which came with the account', async () => {
    const ACCOUNT = '001000000000001AAA';
    /** The platform writes a person account's contact as it takes the account. */
    class PersonTarget extends EmailTarget {
      override insert(objectApiName: string, rows: readonly Row[]): Inserted[] {
        const answers = super.insert(objectApiName, rows);
        if (objectApiName === 'Account') {
          for (const account of this.tables['Account']) {
            const contact = { Id: '003TGT000000777AAA', AccountId: account['Id'] };
            this.tables['Contact'].push({ ...contact, IsPersonAccount: true });
            Object.assign(account, { IsPersonAccount: true, PersonContactId: contact.Id });
          }
        }
        return answers;
      }
    }
    const target = new PersonTarget();
    const rows = sourceRows();
    rows['Account'] = [{ Id: ACCOUNT, LastName: 'Kim', IsPersonAccount: true }];
    const contacts = [{ Id: KIM, AccountId: ACCOUNT, IsPersonAccount: true }];

    const result = await orchestrator(target, rows, {
      querySourceRows: async (soql) => selectRows({ Contact: contacts }, soql),
      sourceFields: async () => ({
        fields: [{ name: 'PersonEmail', type: 'email', referenceTo: [] }],
      }),
    }).execute({
      ...CONFIG,
      objects: [
        objectConfig('EmailMessageRelation', 0),
        objectConfig('EmailMessage', 1),
        objectConfig('Case', 2),
        objectConfig('Account', 3),
      ],
    });

    expect(target.tied()).toEqual(['ToAddress 003TGT000000777AAA']);
    expect(result.status).toBe('success');
  });

  it('links to a relation the target already ties, rather than send it', async () => {
    const target = new EmailTarget();
    target.tables['Contact'].push({ Id: KIM, LastName: 'Kim' });
    target.tables['EmailMessage'].push({ Id: EMAIL, Subject: 'Re: broken' });
    target.tables['EmailMessageRelation'].push({
      Id: '0CZTGT000000009AAA',
      EmailMessageId: EMAIL,
      RelationType: 'ToAddress',
      RelationId: KIM,
      RelationAddress: 'kim@example.com',
    });

    const result = await orchestrator(target).execute({
      ...CONFIG,
      objects: [objectConfig('EmailMessageRelation', 0)],
    });

    expect(target.sent['EmailMessageRelation']).toBeUndefined();
    expect(result.objectResults[0]).toMatchObject({ success: 0, failed: 0, skipped: 3 });
    expect(result.objectResults[0].errors).toContain(
      '1 email relation the target ties already, linked to it and not sent',
    );
  });

  describe('of an email the target holds already, with other addresses than the source', () => {
    /** The passes of one saved configuration on `target`: each finds what those before it copied. */
    const passesOn = (target: EmailTarget) => {
      const pairs = new Map<string, string>();
      const deps: Partial<SyncOrchestratorDeps> = {
        idMap: {
          load: async () => new Map([...pairs].map(([id, copy]) => [id.slice(0, 15), copy])),
          record: async (_config, _orgs, _object, made) => {
            for (const [id, copy] of made) pairs.set(id, copy);
          },
        },
        readSourceIds: async ({ objectApiName }) =>
          (sourceRows()[objectApiName] ?? []).map((row) => String(row['Id'])),
        findInTarget: async (_org, { objectApiName }, _field, ids) =>
          new Map(
            (target.tables[objectApiName] ?? []).flatMap(({ Id: id }) =>
              ids.includes(String(id)) ? [[String(id).toLowerCase(), 1] as const] : [],
            ),
          ),
      };
      return (config: SyncConfig, rows = sourceRows()) =>
        orchestrator(target, rows, deps).execute(config);
    };
    const relationsOf = (result: Awaited<ReturnType<SyncOrchestrator['execute']>>) =>
      result.objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');

    it('is not sent by the pass after the one that left the address out, and ties the email come since', async () => {
      const target = new EmailTarget();
      const pass = passesOn(target);
      const withoutTo: SyncConfig = {
        ...CONFIG,
        objects: CONFIG.objects.map((object) =>
          object.objectApiName === 'EmailMessage'
            ? { ...object, excludedFields: ['ToAddress'] }
            : object,
        ),
      };
      expect(relationsOf(await pass(withoutTo))?.errors).toContain(NOT_WRITTEN);

      const rows = sourceRows();
      const since = '02s000000000005AAA';
      rows['EmailMessage'].push({ ...rows['EmailMessage'][0], Id: since });
      rows['EmailMessageRelation'].push({
        ...relation(5, 'ToAddress', KIM, 'kim@example.com'),
        EmailMessageId: since,
      });
      const second = await pass(CONFIG, rows);

      const [, theNew] = target.tables['EmailMessage'].map((row) => String(row['Id']));
      expect(target.sent['EmailMessage']).toHaveLength(2);
      expect(target.sent['EmailMessageRelation'].map((row) => row['EmailMessageId'])).toEqual([
        theNew,
      ]);
      expect(relationsOf(second)).toMatchObject({ success: 1, failed: 0 });
      expect(relationsOf(second)?.errors).toContain(NOT_WRITTEN);
    });

    it.each([
      ['is not sent of an address it does not hold', 'other@example.com', 0],
      ['is sent of one it holds', 'other@example.com; kim@example.com.invalid', 1],
    ])('found under the id of the source, %s', async (_, ToAddress, sent) => {
      const target = new EmailTarget();
      target.tables['Contact'].push({ Id: KIM, LastName: 'Kim', Email: 'kim@example.com' });
      target.insert('EmailMessage', [{ Subject: 'Re: broken', ToAddress }]);
      target.tables['EmailMessage'][0]['Id'] = EMAIL;
      for (const row of target.tables['EmailMessageRelation']) row['EmailMessageId'] = EMAIL;

      const result = await orchestrator(target).execute({
        ...CONFIG,
        objects: [objectConfig('EmailMessageRelation', 0)],
      });

      expect(target.tied()).toHaveLength(sent);
      expect(relationsOf(result)).toMatchObject({ success: sent, failed: 0 });
      expect(relationsOf(result)?.errors.includes(NOT_WRITTEN)).toBe(sent === 0);
    });
  });

  it('sends the relations of two contacts of one address with it, each one of its own', async () => {
    const target = new EmailTarget();
    const rows = sourceRows();
    rows['Contact'].push({ Id: LEE, LastName: 'Lee' });
    rows['EmailMessageRelation'][2] = relation(3, 'ToAddress', LEE, 'kim@example.com');

    const result = await orchestrator(target, rows).execute(CONFIG);

    const [kim, lee] = target.tables['Contact'].map(({ Id: id }) => String(id));
    expect(target.tied()).toEqual([`ToAddress ${kim}`, `ToAddress ${lee}`]);
    expect(result.totalFailed).toBe(0);
  });

  it('ties the email by the address of its contact when the user leaves out that of the relation', async () => {
    const target = new EmailTarget();
    const held: SyncCountedWrite[] = [];

    const result = await orchestrator(target, sourceRows(), {
      countSource: async (_org, { objectApiName }) => sourceRows()[objectApiName].length,
      writeGate: {
        hold: async (counted: SyncCountedWrite) => {
          held.push(counted);
          return { answer: { go: true } };
        },
      } as unknown as SyncWriteGate,
    }).execute({
      ...CONFIG,
      objects: CONFIG.objects.map((object) =>
        object.objectApiName === 'EmailMessageRelation'
          ? { ...object, excludedFields: ['RelationAddress'] }
          : object,
      ),
    });

    expect(target.tied()).toEqual([`ToAddress ${String(target.tables['Contact'][0]['Id'])}`]);
    expect(target.tables['EmailMessageRelation']).toHaveLength(3);
    expect(result.totalFailed).toBe(0);
    expect(JSON.stringify(result.objectResults)).not.toContain('not written');
    // Its gate counts the reads that find that address.
    expect(held[0].objects.filter(({ addressLeftOut }) => addressLeftOut)).toEqual([
      expect.objectContaining({ objectApiName: 'EmailMessageRelation' }),
    ]);
  });

  it('leaves them all to the platform when the user leaves out whom they are tied to', async () => {
    const target = new EmailTarget();

    const result = await orchestrator(target).execute({
      ...CONFIG,
      objects: CONFIG.objects.map((object) =>
        object.objectApiName === 'EmailMessageRelation'
          ? { ...object, excludedFields: ['RelationId'] }
          : object,
      ),
    });

    expect(target.sent['EmailMessageRelation']).toBeUndefined();
    expect(result.totalFailed).toBe(0);
  });

  it('counts in a simulation what the run then does', async () => {
    const target = new EmailTarget();

    const simulation = await orchestrator(target).simulate(CONFIG);

    const relations = simulation.objects.find((o) => o.objectApiName === 'EmailMessageRelation');
    expect(relations).toMatchObject({ insert: 1, refused: 0 });
    expect(relations?.notes).toEqual(expect.arrayContaining([LEFT, UNTIED]));
    expect(target.sent).toEqual({});
  });
});

describe('SyncOrchestrator — the relations of emails its gate counts', () => {
  const RELATIONS = 'EmailMessageRelation';
  const MEASURES: SyncWriteMeasures = {
    readStorage: async () => ({
      maxMB: 500,
      remainingMB: 500,
      dailyApiRequests: { max: 5_000_000, remaining: 4_999_155 },
    }),
    readApiBudget: async () => ({ max: 5_000_000, remaining: 4_999_155 }),
    readAutomation: async () => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 1,
    }),
    readLimits: async () => ({}),
    readDeliverability: async () => ({ reading: { level: 'withheld' }, requests: 2 }),
    emails: { target: 'TARGET', accepted: false },
    confirmAboveRecords: 2_000,
  };
  /** A run held to the gate of the product, whose counts the source answers under each filter. */
  const gated = (
    target: EmailTarget,
    rows = sourceRows(),
    extra: Partial<SyncOrchestratorDeps> = {},
  ) => {
    const counted: SyncCountedWrite[] = [];
    const checks: SyncWriteCheck[] = [];
    const gate = syncWriteGate(MEASURES, {
      policy: 'refuse',
      org: 'TARGET',
      orgTier: 'development',
    });
    return {
      counted,
      checks,
      sync: orchestrator(target, rows, {
        countSource: async (_org, { objectApiName, where }) =>
          selectRows(
            rows as Parameters<typeof selectRows>[0],
            `SELECT Id FROM ${objectApiName} WHERE ${where ?? 'Id != null'}`,
          ).length,
        writeGate: {
          measure: (write) => {
            counted.push(write);
            return gate.measure(write);
          },
          hold: async (write) => {
            counted.push(write);
            const held = await gate.hold(write);
            checks.push(held.check);
            return held;
          },
        },
        ...extra,
      }),
    };
  };
  const rowsOf = (check: SyncWriteCheck | undefined): number =>
    check?.objects.find(({ objectApiName }) => objectApiName === RELATIONS)?.rows ?? 0;
  const written = (target: EmailTarget): number =>
    Object.values(target.sent).reduce((sum, rows) => sum + rows.length, 0);
  const copiedToLee = (): Record<string, Row[]> => {
    const rows = sourceRows();
    rows[RELATIONS][2] = relation(3, 'CcAddress', LEE, 'lee@example.com');
    return rows;
  };
  const excluding = (objectApiName: string, excludedFields: string[]): SyncConfig => ({
    ...CONFIG,
    objects: CONFIG.objects.map((object) =>
      object.objectApiName === objectApiName ? { ...object, excludedFields } : object,
    ),
  });

  it('counts the ones the run writes, in its gate as in its simulation, and says the others apart', async () => {
    const target = new EmailTarget();
    const { sync, checks } = gated(target);

    const simulation = await sync.simulate(CONFIG);
    const result = await sync.execute(CONFIG);

    expect(target.sent[RELATIONS]).toHaveLength(1);
    expect(rowsOf(checks[0])).toBe(1);
    expect(checks[0].total).toBe(written(target));
    expect(checks[0].leftToThePlatform).toEqual([
      { objectApiName: RELATIONS, rows: 1, note: LEFT },
      { objectApiName: RELATIONS, rows: 1, untied: 'target', note: UNTIED },
    ]);
    // Its dry run says the same total, and none of what it counts is left unwritten.
    expect(simulation.writeCheck).toMatchObject({
      total: checks[0].total,
      objects: checks[0].objects,
      leftToThePlatform: checks[0].leftToThePlatform,
    });
    expect(simulation.writeCheck).not.toHaveProperty('notWritten');
    expect(result.totalSuccess).toBe(checks[0].total);
  });

  it('counts those of an address the emails go in without for none, left out of the run or closed in the target', async () => {
    const email = DESCRIBES['EmailMessage'];
    const creatable = new Set([...email.creatable].filter((name) => name !== 'CcAddress'));
    const cases: Array<[SyncConfig, Partial<SyncOrchestratorDeps>]> = [
      [excluding('EmailMessage', ['CcAddress']), {}],
      [
        CONFIG,
        {
          describeTargetFields: async (object) =>
            object === 'EmailMessage' ? { ...email, creatable } : DESCRIBES[object],
        },
      ],
    ];
    for (const [config, extra] of cases) {
      const target = new EmailTarget();
      target.tables['Contact'].push({ Id: LEE, LastName: 'Lee' });
      const { sync, checks } = gated(target, copiedToLee(), extra);

      const simulation = await sync.simulate(config);
      await sync.execute(config);

      expect(rowsOf(checks[0])).toBe(target.sent[RELATIONS].length);
      expect(checks[0].total).toBe(written(target));
      expect(checks[0].leftToThePlatform).toEqual([
        { objectApiName: RELATIONS, rows: 1, untied: 'target', note: UNTIED },
        { objectApiName: RELATIONS, rows: 1, untied: 'address', note: NOT_WRITTEN },
      ]);
      expect(simulation.writeCheck?.total).toBe(checks[0].total);
      expect(simulation.writeCheck?.leftToThePlatform).toEqual(checks[0].leftToThePlatform);
    }
  });

  it('counts none of them when the run leaves out whom they are tied to', async () => {
    const target = new EmailTarget();
    const { sync, checks } = gated(target);

    await sync.execute(excluding(RELATIONS, ['RelationId']));

    expect(target.sent[RELATIONS]).toBeUndefined();
    expect(rowsOf(checks[0])).toBe(0);
    expect(checks[0].total).toBe(written(target));
    expect(checks[0].leftToThePlatform).toEqual([
      expect.objectContaining({ objectApiName: RELATIONS, rows: 3 }),
    ]);
  });

  it('has the reads that ask the target of the ones not sent in its price', async () => {
    const { sync, counted } = gated(new EmailTarget());

    await sync.execute(CONFIG);

    expect(counted[0].objects.find((o) => o.objectApiName === RELATIONS)).toMatchObject({
      rows: 1,
      askedAndNotSent: 1,
    });
  });

  it('counts in, and says, those of a contact that comes with a person account', async () => {
    const target = new EmailTarget();
    const rows = sourceRows();
    rows['Account'] = [{ Id: '001000000000001AAA', LastName: 'Kim', IsPersonAccount: true }];
    const { sync, checks } = gated(target, rows, { countPersonAccounts: async () => 1 });

    await sync.execute({
      ...CONFIG,
      objects: [
        objectConfig(RELATIONS, 0),
        objectConfig('EmailMessage', 1),
        objectConfig('Case', 2),
        objectConfig('Account', 3),
      ],
    });

    // Whether Kim's comes with the account, only the run tells.
    expect(rowsOf(checks[0])).toBe(1);
    expect(checks[0].relationsMayBeUntied).toBe(1);
  });

  it('of rows a mapping changes, takes off those the source tells by a count, and says the others may not go', async () => {
    const target = new EmailTarget();
    const { sync, checks } = gated(target);
    const mapped: SyncConfig = {
      ...CONFIG,
      objects: CONFIG.objects.map((object) =>
        object.objectApiName === RELATIONS
          ? {
              ...object,
              addOnFields: [{ fieldApiName: 'Note__c', value: 'x', overwriteExisting: false }],
            }
          : object,
      ),
    };

    await sync.execute(mapped);

    expect(rowsOf(checks[0])).toBe(2);
    expect(checks[0].leftToThePlatform).toEqual([
      { objectApiName: RELATIONS, rows: 1, note: LEFT },
    ]);
    expect(checks[0].relationsMayBeUntied).toBe(2);
  });
});
