/**
 * A run that anonymizes replaces what a name holds of a person — an
 * opportunity's, an asset's, a record's of one's own object — unless its
 * configuration finds the target's records by it. The describe marks such a
 * name `idLookup`: an upsert may match on it, which says nothing of what this
 * one does. Matched on, it goes as read, run after run, and no record is
 * written a second time.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import { scopeFingerprint, type SyncDeltaStore, type SyncWatermark } from './SyncDelta.js';
import {
  nodeSyncRunCreations,
  syncMatchFieldsOf,
  type SyncRunCreations,
} from './SyncRunCreations.js';
import { SYNC_KEY_ANONYMIZED } from './earlierKeys.js';
import { syncAnonymizationLines } from './syncAnonymization.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { fingerprintOf } from '../frozendataset/FrozenSalt.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SALT = 'a-team-salt-of-sixteen-characters';

type Row = Record<string, unknown>;

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** What a name holds of the contact it was given for. */
const PERSONAL = 'Marie Dupont marie.dupont@acme.example +33 6 12 34 56 78';
/** Any of it, in what a run wrote. */
const OF_MARIE = /Marie|Dupont|acme\.example|12 34 56/i;

const OLD = '2026-01-01T00:00:00.000Z';
const NEW = '2026-06-01T00:00:00.000Z';

const SOURCE = (): Record<string, Row[]> => ({
  Contact: [
    {
      Id: fakeId('003', 1),
      FirstName: 'Marie',
      LastName: 'Dupont',
      Ext_Id__c: 'C-1',
      SystemModstamp: OLD,
    },
  ],
  Opportunity: [
    {
      Id: fakeId('006', 1),
      Name: `Contrat ${PERSONAL}`,
      NextStep: `Appeler ${PERSONAL}`,
      StageName: 'Won',
      Ext_Id__c: 'O-1',
      SystemModstamp: OLD,
    },
    {
      Id: fakeId('006', 2),
      Name: 'Marie Galante, lot 12',
      NextStep: 'Signer',
      StageName: 'Won',
      Ext_Id__c: 'O-2',
      SystemModstamp: OLD,
    },
  ],
});

const text = (name: string, over: object = {}) => ({
  name,
  type: 'string',
  length: 255,
  createable: true,
  updateable: true,
  filterable: true,
  ...over,
});
const ID = { name: 'Id', type: 'id', createable: false, idLookup: true, filterable: true };
const KEY = text('Ext_Id__c', { externalId: true, idLookup: true });

/** The target's describes, `idLookup` as an org gives it. */
const TARGET = Object.fromEntries(
  Object.entries({
    Contact: [ID, text('FirstName'), text('LastName'), KEY],
    Opportunity: [ID, text('Name', { idLookup: true }), text('NextStep'), text('StageName'), KEY],
  }).map(([name, fields]) => [
    name,
    targetWriteFieldsOf({ name, createable: true, updateable: true, fields }),
  ]),
);

const objectConfig = (
  objectApiName: string,
  overrides?: Partial<SyncObjectConfig>,
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...overrides,
});

/** The contacts by their External ID, the opportunities as the test asks. */
const config = (
  opportunity: Partial<SyncObjectConfig>,
  overrides?: Partial<SyncConfig>,
): SyncConfig => ({
  id: 'config-1',
  name: 'Opportunities',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    objectConfig('Contact', { operation: 'upsert', externalIdField: 'Ext_Id__c' }),
    objectConfig('Opportunity', opportunity),
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

/** A target that keeps what it is written, and finds a record by a key in any case, as an org does. */
class Org {
  readonly held: Record<string, Row[]> = {};
  private next = 1;

  rows(objectApiName: string): Row[] {
    return (this.held[objectApiName] ??= []);
  }

  insert(objectApiName: string, records: readonly Row[]): OperationOutcome[] {
    return records.map((record) => {
      const id = fakeId('0tg', this.next++);
      this.rows(objectApiName).push({ ...record, Id: id });
      return { id, success: true, errors: [], created: true };
    });
  }

  upsert(objectApiName: string, key: string, records: readonly Row[]): OperationOutcome[] {
    return records.map((record) => {
      const asked = String(record[key]).toLowerCase();
      const found = this.rows(objectApiName).find((r) => String(r[key]).toLowerCase() === asked);
      if (!found) return this.insert(objectApiName, [record])[0];
      Object.assign(found, record, { Id: found.Id });
      return { id: String(found.Id), success: true, errors: [], created: false };
    });
  }

  update(objectApiName: string, records: readonly Row[]): OperationOutcome[] {
    return records.map((record) => {
      const found = this.rows(objectApiName).find((held) => held.Id === record.Id);
      if (!found) return { success: false, errors: ['INVALID_ID_FIELD: invalid record id'] };
      Object.assign(found, record);
      return { id: String(found.Id), success: true, errors: [], created: false };
    });
  }

  /** `SELECT … WHERE a IN ('…') AND b IN ('…')`, compared in any case. */
  query(soql: string): Row[] {
    const [, object, where] = /^SELECT .+ FROM (\w+) WHERE (.+)$/.exec(soql) ?? [];
    if (!object) throw new Error(`unread statement ${soql}`);
    const clauses = where.split(/ AND (?=\w+ IN \()/).map((clause) => {
      const [, field, list] = /^(\w+) IN \((.*)\)$/s.exec(clause) ?? [];
      return {
        field,
        values: [...list.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].toLowerCase()),
      };
    });
    return this.rows(object).filter((row) =>
      clauses.every(({ field, values }) => values.includes(String(row[field]).toLowerCase())),
    );
  }
}

let target: Org;
let source: Record<string, Row[]>;

const deps = (over: Partial<SyncOrchestratorDeps> = {}): SyncOrchestratorDeps => ({
  dataSync: new DataSync({
    insert: async (object, records) => target.insert(object, records),
    update: async (object, records) => target.update(object, records),
    upsert: async (object, key, records) => target.upsert(object, key, records),
    delete: async () => [],
    describeTargetFields: async (name) => TARGET[name],
  }),
  conflictResolver: new ConflictResolver(),
  fieldMapping: new FieldMappingService(),
  transformPipeline: new TransformPipeline(),
  querySource: async (_org, { objectApiName }, read) =>
    source[objectApiName]
      .filter((row) => !read?.changedSince || String(row.SystemModstamp) > read.changedSince)
      .map((row) => ({ ...row })),
  queryTarget: async (_org, { objectApiName }) =>
    target.rows(objectApiName).map((row) => ({ ...row })),
  findInTarget: async () => new Map(),
  describeTargetFields: async (name) => TARGET[name],
  queryTargetRows: async (soql) => target.query(soql),
  anonymization: {
    mode: 'everything',
    salt: async () => ({ salt: SALT, source: 'secretStorage' }),
    names: {
      describe: async (name) => ({
        fields: Object.keys(source[name]?.[0] ?? {}).map((field) => ({ name: field })),
      }),
      query: async (soql) => {
        const [, select, object] = /^SELECT (.*?) FROM (\w+)/.exec(soql)!;
        const columns = select.split(', ');
        return {
          records: (source[object] ?? []).map((row) =>
            Object.fromEntries(columns.map((column) => [column, row[column] ?? null])),
          ),
          done: true,
        };
      },
      queryMore: async () => ({ records: [], done: true }),
    },
  },
  ...over,
});

const run = (asked: SyncConfig, over: Partial<SyncOrchestratorDeps> = {}) =>
  new SyncOrchestrator(deps(over)).execute(asked);

const names = (): unknown[] => target.rows('Opportunity').map(({ Name }) => Name);

beforeEach(() => {
  target = new Org();
  source = SOURCE();
});

describe('SyncOrchestrator, a name an upsert may match on', () => {
  it('replaces what it holds of a person in an insert, as the texts beside it, and leaves a name like theirs', async () => {
    const result = await run(config({}));

    expect(result.status).toBe('success');
    const [first, second] = target.rows('Opportunity');
    expect(String(first.Name)).toMatch(/^Contrat \S/);
    expect(first.Name).not.toMatch(OF_MARIE);
    expect(first.NextStep).not.toMatch(OF_MARIE);
    // The island, and the lot's number: nobody of the run.
    expect(second.Name).toBe('Marie Galante, lot 12');
    expect(result.anonymization).toMatchObject({
      shortTexts: { Opportunity: ['Name', 'NextStep', 'StageName'] },
    });
  });

  it('replaces it in an upsert that matches on another field, run after run on the same records', async () => {
    const byKey = config({ operation: 'upsert', externalIdField: 'Ext_Id__c' });
    await run(byKey);
    const first = names();
    await run(byKey);

    expect(first[0]).not.toMatch(OF_MARIE);
    expect(names()).toEqual(first);
  });

  it('replaces it where a key left beside it matches nothing: an insert finds no record, an update goes by id', async () => {
    await run(config({ externalIdField: 'Name' }));
    expect(names()[0]).not.toMatch(OF_MARIE);

    target = new Org();
    target.rows('Opportunity').push(...SOURCE().Opportunity.map((row) => ({ ...row })));
    const updated = await run(config({ operation: 'update', externalIdField: 'Name' }));
    expect(updated.status).toBe('success');
    expect(names()).toHaveLength(2);
    expect(names()[0]).not.toMatch(OF_MARIE);
  });

  it('writes it as read in an upsert that matches on it, finds its records again, and doubles none', async () => {
    const byName = config({ operation: 'upsert', externalIdField: 'Name' });
    await run(byName);
    await run(byName);
    source.Opportunity[0].NextStep = 'Relancer';
    const third = await run(byName);

    expect(names()).toEqual([`Contrat ${PERSONAL}`, 'Marie Galante, lot 12']);
    expect(target.rows('Opportunity')[0].NextStep).toBe('Relancer');
    expect(third.objectResults[1]).toMatchObject({ objectApiName: 'Opportunity', success: 2 });
  });

  it('writes it as read among the fields of a key, whatever their case, and doubles none', async () => {
    const byBoth = config({ operation: 'upsert', matchKey: ['name', 'StageName'] });
    await run(byBoth);
    await run(byBoth);

    expect(names()).toEqual([`Contrat ${PERSONAL}`, 'Marie Galante, lot 12']);
  });

  it('settles a two-way run on it as read, and on another key replaces it with no conflict the next time', async () => {
    const twoWay = (externalIdField: string) =>
      config(
        { operation: 'upsert', externalIdField },
        { direction: 'bidirectional', conflictStrategy: 'source_wins' },
      );
    await run(twoWay('Name'));
    const byName = await run(twoWay('Name'));
    expect(names()).toEqual([`Contrat ${PERSONAL}`, 'Marie Galante, lot 12']);
    expect(byName.objectResults[1].conflictCount).toBe(0);

    target = new Org();
    await run(twoWay('Ext_Id__c'));
    const byKey = await run(twoWay('Ext_Id__c'));
    expect(names()).toHaveLength(2);
    expect(names()[0]).not.toMatch(OF_MARIE);
    expect(byKey.objectResults[1].conflictCount).toBe(0);
  });

  it('reads whole once a configuration the last version ran, and replaces the names it left there', async () => {
    const asked = config({ operation: 'upsert', externalIdField: 'Ext_Id__c' }, { mode: 'delta' });
    // What 1.95 left: the records, the name as read, and its watermark.
    target.insert('Contact', SOURCE().Contact);
    target.insert('Opportunity', SOURCE().Opportunity);
    let entries: SyncWatermark[] = asked.objects.map((object) => ({
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objectApiName: object.objectApiName,
      watermark: NEW,
      fingerprint: scopeFingerprint(asked, object),
      recordedAt: NEW,
      anonymizedWith: `${fingerprintOf(SALT)}+morefields`,
    }));
    const deltaStore: SyncDeltaStore = {
      load: () => ({ kind: 'stored', state: { version: 1, entries } }),
      record: (_config, watermark) => {
        entries = [
          ...entries.filter((entry) => entry.objectApiName !== watermark.objectApiName),
          watermark,
        ];
      },
    };
    const delta = {
      deltaStore,
      deltaReads: {
        latestModstamp: async () => NEW,
        deletedRows: async () => ({ records: [], truncated: false }),
        heldInSource: async () => new Set<string>(),
        targetIdsByKey: async () => new Map<string, string[]>(),
      },
    };

    const first = await run(asked, delta);
    expect(first.objectResults[1].delta).toMatchObject({
      read: 'full',
      reason: 'anonymization_rule_changed',
    });
    expect(names()).toHaveLength(2);
    expect(names()[0]).not.toMatch(OF_MARIE);

    const second = await run(asked, delta);
    expect(second.objectResults[1].delta?.read).toBe('delta');
    expect(names()).toHaveLength(2);
  });
});

describe('SyncOrchestrator, the key of a configuration changed between two runs', () => {
  let dir: string;
  let files: SyncRunCreations;
  let count = 0;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-keys-'));
    files = nodeSyncRunCreations(dir);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** What a run keeps on this machine, and reads of the runs before it, as a caller gives it. */
  const keeping = (asked: SyncConfig): Partial<SyncOrchestratorDeps> => ({
    creations: files.recorder({
      runId: `run-${++count}`,
      configId: asked.id,
      configName: asked.name,
      sourceOrgId: asked.sourceOrgId,
      targetOrgId: asked.targetOrgId,
      matchFields: syncMatchFieldsOf(asked.objects),
    }),
    earlierRuns: {
      list: () => files.list(),
      pathOf: (runId) => `${runId}.ndjson`,
      target: { targetOrgId: asked.targetOrgId },
      wayOut: (file) => `take back ${file}`,
    },
  });
  const runKept = (asked: SyncConfig, over: Partial<SyncOrchestratorDeps> = {}) =>
    run(asked, { ...keeping(asked), ...over });
  const standard = { anonymization: { mode: 'standard' as const } };
  const byName = config({ operation: 'upsert', externalIdField: 'Name' });
  const byKey = config({ operation: 'upsert', externalIdField: 'Ext_Id__c' });

  it.each([
    ['anonymizes', {}],
    ['does not', standard],
  ])(
    'refuses an upsert on a name an earlier run anonymized, and its dry run, when the run %s: no copy is made twice',
    async (_which, over) => {
      const first = `run-${count + 1}.ndjson`;
      await runKept(config({}));
      const copied = names();
      expect(copied[0]).not.toMatch(OF_MARIE);

      const said =
        `1 Opportunity record an earlier run copied and anonymized (${first}) no longer holds the ` +
        "source's value in Name: matched on it, it would be written a second time. Match " +
        'Opportunity on a field no run anonymizes, such as an External ID; or take back ' +
        `${first}, then run again. Nothing was written.`;
      const held = structuredClone(target.held);
      await expect(runKept(byName, over)).rejects.toMatchObject({
        code: SYNC_KEY_ANONYMIZED,
        message: said,
      });
      const simulated = await new SyncOrchestrator(deps({ ...keeping(byName), ...over })).simulate(
        byName,
      );
      expect(simulated).toMatchObject({ error: said, errorCode: SYNC_KEY_ANONYMIZED });
      expect(target.held).toEqual(held);

      // Its two ways out: another key, or the run taken back.
      const other = await runKept(byKey, over);
      expect(other.status).toBe('success');
      expect(names()).toHaveLength(2);
      target.held.Opportunity = [];
      expect((await runKept(byName, over)).status).toBe('success');
      expect(names()).toEqual([`Contrat ${PERSONAL}`, 'Marie Galante, lot 12']);
    },
  );

  describe('a run that anonymizes nothing, whose emails and phone numbers are made unreachable', () => {
    const contact = targetWriteFieldsOf({
      name: 'Contact',
      createable: true,
      updateable: true,
      fields: [
        ID,
        text('LastName'),
        text('Email', { type: 'email', length: 80, idLookup: true }),
        text('Phone', { type: 'phone', length: 40 }),
        KEY,
      ],
    });
    const describeTargetFields = async () => contact;
    const contacts = (
      over: Partial<SyncObjectConfig>,
      of: Partial<SyncConfig> = {},
    ): SyncConfig => ({ ...config({}, of), objects: [objectConfig('Contact', over)] });
    const inserted = contacts({});
    const byEmail = contacts({ operation: 'upsert', externalIdField: 'Email' });
    /** A run in the default mode, its writes with it. */
    const plain = (): Partial<SyncOrchestratorDeps> => ({
      ...standard,
      describeTargetFields,
      dataSync: new DataSync({
        insert: async (object, records) => target.insert(object, records),
        update: async (object, records) => target.update(object, records),
        upsert: async (object, key, records) => target.upsert(object, key, records),
        delete: async () => [],
        describeTargetFields,
      }),
    });
    const emails = (): unknown[] => target.rows('Contact').map(({ Email }) => Email);

    beforeEach(() => {
      const marie = { LastName: 'Dupont', Email: 'marie@acme.example', Phone: '+33612345678' };
      source = {
        Contact: [{ Id: fakeId('003', 1), ...marie, Ext_Id__c: 'C-1', SystemModstamp: OLD }],
      };
    });

    it('is refused an upsert on the email, and its dry run: no contact is made twice', async () => {
      const first = `run-${count + 1}.ndjson`;
      await runKept(inserted, plain());
      expect(emails()).toEqual(['marie@acme.example.invalid']);

      const said =
        '1 Contact record an earlier run copied with its emails and phone numbers made ' +
        `unreachable (${first}) no longer holds the source's value in Email: matched on it, it ` +
        'would be written a second time. Match Contact on a field no run makes unreachable, such ' +
        `as an External ID; or take back ${first}, then run again. Nothing was written.`;
      const simulated = await new SyncOrchestrator(
        deps({ ...keeping(byEmail), ...plain() }),
      ).simulate(byEmail);
      expect(simulated).toMatchObject({ error: said, errorCode: SYNC_KEY_ANONYMIZED });
      await expect(runKept(byEmail, plain())).rejects.toMatchObject({
        code: SYNC_KEY_ANONYMIZED,
        message: said,
      });
      expect(emails()).toEqual(['marie@acme.example.invalid']);

      // Its two ways out: an External ID, or the run taken back.
      const byKey = contacts({ operation: 'upsert', externalIdField: 'Ext_Id__c' });
      expect((await runKept(byKey, plain())).status).toBe('success');
      expect(target.rows('Contact')).toHaveLength(1);
      target.held.Contact = [];
      expect((await runKept(byEmail, plain())).status).toBe('success');
      expect(emails()).toEqual(['marie@acme.example']);
    });

    it('is refused one on the phone among the fields of a key', async () => {
      await runKept(inserted, plain());
      const byPhone = contacts({ operation: 'upsert', matchKey: ['LastName', 'Phone'] });
      await expect(runKept(byPhone, plain())).rejects.toMatchObject({
        code: SYNC_KEY_ANONYMIZED,
        message: expect.stringContaining("no longer holds the source's value in Phone"),
      });
    });

    it('goes on matching on the email it always matched on, or that a run was asked to keep', async () => {
      await runKept(byEmail, plain());
      await runKept(byEmail, plain());
      expect(emails()).toEqual(['marie@acme.example']);

      target = new Org();
      const keeps = { keepContactPoints: true };
      await runKept(contacts({}, keeps), plain());
      expect(emails()).toEqual(['marie@acme.example']);
      expect((await runKept(byEmail, plain())).status).toBe('success');
      expect(target.rows('Contact')).toHaveLength(1);
    });
  });

  describe('a run that left the field out', () => {
    const contacts = (over: Partial<SyncObjectConfig>): SyncConfig => ({
      ...config({}),
      objects: [objectConfig('Contact', over)],
    });
    const byKey = contacts({ operation: 'upsert', externalIdField: 'Ext_Id__c' });
    /** The target's rule on the field, which its admin lifts since. */
    const refusing = new DataSync({
      insert: async (object, records) =>
        records.map((record) =>
          record.Ext_Id__c === undefined
            ? target.insert(object, [record])[0]
            : {
                success: false,
                errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no badge yet'],
                errorDetails: [
                  {
                    statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                    message: 'no badge yet',
                    fields: ['Ext_Id__c'],
                  },
                ],
              },
        ),
      update: async (object, records) => target.update(object, records),
      upsert: async (object, key, records) => target.upsert(object, key, records),
      delete: async () => [],
      describeTargetFields: async (name) => TARGET[name],
    });

    it.each([
      ['the target refused it', { dataSync: refusing }],
      [
        "the source's user read it masked",
        {
          maskedSourceFields: Object.assign(async () => ['Ext_Id__c'], {
            unread: () => undefined,
          }),
        },
      ],
    ])('refuses an upsert on it since, where %s: no contact is made twice', async (_why, over) => {
      const first = `run-${count + 1}.ndjson`;
      await runKept(contacts({}), { ...standard, ...over });
      expect(target.rows('Contact')).toHaveLength(1);
      expect(target.rows('Contact')[0]).not.toHaveProperty('Ext_Id__c');

      await expect(runKept(byKey, standard)).rejects.toMatchObject({
        code: SYNC_KEY_ANONYMIZED,
        message: expect.stringContaining(
          `1 Contact record an earlier run copied without that field (${first}) does not hold ` +
            "the source's value in Ext_Id__c",
        ),
      });
      expect(target.rows('Contact')).toHaveLength(1);

      // Filled in the target since, the upsert finds it.
      target.rows('Contact')[0].Ext_Id__c = 'C-1';
      expect((await runKept(byKey, standard)).status).toBe('success');
      expect(target.rows('Contact')).toHaveLength(1);
    });
  });

  it('refuses it on the fields of a key too, and not a name the run replaced nothing in', async () => {
    const byBoth = config({ operation: 'upsert', matchKey: ['Name', 'StageName'] });
    await runKept(config({}));
    await expect(runKept(byBoth)).rejects.toMatchObject({ code: SYNC_KEY_ANONYMIZED });
    expect(names()).toHaveLength(2);

    source.Opportunity = [source.Opportunity[1]];
    expect((await runKept(byBoth)).status).toBe('success');
    expect((await runKept(byName)).status).toBe('success');
    expect(names()).toHaveLength(2);
  });

  it('writes the records its key finds beside one whose name is empty now, which it holds back', async () => {
    source.Opportunity[1].Name = 'Signature Jeanne Petit';
    source.Contact.push({
      ...source.Contact[0],
      Id: fakeId('003', 2),
      FirstName: 'Jeanne',
      LastName: 'Petit',
      Ext_Id__c: 'C-2',
    });
    await runKept(config({}));
    // The second is another record of the target too: it is the one written over.
    target.insert('Opportunity', [source.Opportunity[1]]);
    source.Opportunity[0].Name = '';

    const simulated = await new SyncOrchestrator(deps(keeping(byName))).simulate(byName);
    expect(simulated.error).toBeUndefined();
    const result = await runKept(byName);

    expect(result.objectResults[1]).toMatchObject({ success: 1, failed: 1 });
    expect(result.objectResults[1].errors.join(' ')).toContain('MATCH_KEY_EMPTY');
    expect(names()).toHaveLength(3);
  });

  it('writes over the record that holds the name, where an older run already made one more', async () => {
    await runKept(config({}));
    target.insert('Opportunity', [SOURCE().Opportunity[0]]);

    const result = await runKept(byName);

    expect(result.status).toBe('success');
    expect(names()).toHaveLength(3);
  });

  it('ends a run, and its dry run, whose read of the copies the target refuses, with what it refused', async () => {
    await runKept(config({}));
    const held = structuredClone(target.held);
    const refused = 'INVALID_FIELD: No such column Name';
    const over = { queryTargetRows: async () => Promise.reject(new Error(refused)) };

    await expect(runKept(byName, over)).rejects.toMatchObject({
      name: 'SyncRunFailure',
      message: refused,
      result: { configId: byName.id, status: 'failure', error: refused, objectResults: [] },
    });
    expect(
      await new SyncOrchestrator(deps({ ...keeping(byName), ...over })).simulate(byName),
    ).toMatchObject({ configId: byName.id, objects: [], error: refused });
    expect(target.held).toEqual(held);
  });

  it('ends as cancelled a run, and its dry run, stopped while it reads the copies', async () => {
    await runKept(config({}));
    const held = structuredClone(target.held);
    /** Stopped as the first read of the target goes, whether the org answers it or it breaks. */
    const stopped = (answer: (soql: string) => Row[]): Partial<SyncOrchestratorDeps> => {
      const controller = new AbortController();
      return {
        signal: controller.signal,
        queryTargetRows: async (soql) => {
          controller.abort();
          return answer(soql);
        },
      };
    };
    const broken = (): Row[] => {
      throw new Error('The request was aborted');
    };
    for (const answer of [(soql: string) => target.query(soql), broken]) {
      expect(await runKept(byName, stopped(answer))).toMatchObject({
        cancelled: true,
        totalProcessed: 0,
        objectResults: [],
      });
      const simulated = await new SyncOrchestrator(
        deps({ ...keeping(byName), ...stopped(answer) }),
      ).simulate(byName);
      expect(simulated).toMatchObject({ cancelled: true, objects: [] });
      expect(simulated.error).toBeUndefined();
    }
    expect(target.held).toEqual(held);
  });

  it('leaves as read still a name an earlier run matched on, so that the configuration may go back to it', async () => {
    await runKept(byName);
    const changed = await runKept(byKey);
    expect(changed.anonymization).toMatchObject({
      shortTexts: { Opportunity: ['NextStep', 'StageName'] },
      // Named, with why: this configuration may go back to it.
      keysAsRead: { Opportunity: ['Name'] },
      heldInKeys: { Opportunity: { Name: 1 } },
      matchedBefore: { Opportunity: ['Name'] },
    });
    expect(names()).toEqual([`Contrat ${PERSONAL}`, 'Marie Galante, lot 12']);

    expect((await runKept(byName)).status).toBe('success');
    expect(names()).toHaveLength(2);

    // Another configuration never matched on it.
    await runKept({ ...byKey, id: 'config-2' });
    expect(names()[0]).not.toMatch(OF_MARIE);
  });

  it('replaces the name an earlier run that copied everything as read matched on', async () => {
    await runKept(byName, standard);
    await runKept(byKey);

    expect(names()).toHaveLength(2);
    expect(names()[0]).not.toMatch(OF_MARIE);
  });
});

describe('SyncOrchestrator, what a run leaves as read is named', () => {
  const byName = config({ operation: 'upsert', externalIdField: 'Name' });

  it('names the name it matches on, with the records that hold a person, once written and in its dry run', async () => {
    const simulated = await new SyncOrchestrator(deps()).simulate(byName);
    const result = await run(byName);

    for (const report of [simulated.anonymization, result.anonymization]) {
      expect(report).toMatchObject({
        matchedAsRead: { Opportunity: 'Name' },
        // The first: the island, in the second, is nobody of the run.
        heldInKeys: { Opportunity: { Name: 1 } },
      });
      expect(report).not.toHaveProperty('keysAsRead');
    }
    // The value left stays the source's: naming it changes nothing of it.
    expect(names()).toEqual([`Contrat ${PERSONAL}`, 'Marie Galante, lot 12']);
  });

  it('names nothing of a name it matches on that holds nobody', async () => {
    source.Opportunity = [source.Opportunity[1]];
    const { anonymization } = await run(byName);
    expect(anonymization).not.toHaveProperty('matchedAsRead');
    expect(anonymization).not.toHaveProperty('heldInKeys');
  });

  it('names an External ID and a unique text that hold a person, which it matches on or not', async () => {
    source.Opportunity[0].Ext_Id__c = 'DUPONT Marie';
    source.Opportunity[0].Ref__c = 'marie.dupont@acme.example';
    source.Opportunity[1].Ref__c = 'R-2';
    const unique = targetWriteFieldsOf({
      name: 'Opportunity',
      createable: true,
      updateable: true,
      fields: [
        ID,
        text('Name', { idLookup: true }),
        text('NextStep'),
        text('StageName'),
        KEY,
        text('Ref__c', { unique: true }),
      ],
    });
    const describeTargetFields = async (name: string) =>
      name === 'Opportunity' ? unique : TARGET[name];

    const inserted = await run(config({}), { describeTargetFields });
    expect(inserted.anonymization).toMatchObject({
      keysAsRead: { Opportunity: ['Ext_Id__c', 'Ref__c'] },
      heldInKeys: { Opportunity: { Ext_Id__c: 1, Ref__c: 1 } },
    });

    target = new Org();
    const byKey = config({ operation: 'upsert', externalIdField: 'Ext_Id__c' });
    const upserted = await run(byKey, { describeTargetFields });
    expect(upserted.anonymization).toMatchObject({
      matchedAsRead: { Opportunity: 'Ext_Id__c' },
      keysAsRead: { Opportunity: ['Ref__c'] },
    });
  });

  it('names it among the fields of a key, and in what is said of that key', async () => {
    const result = await run(config({ operation: 'upsert', matchKey: ['Name', 'StageName'] }));
    expect(result.anonymization?.matchedAsRead).toEqual({ Opportunity: 'Name' });
  });

  it('names the texts it cuts to the length the target gives their field, in its dry run and once written, and none it leaves as read', async () => {
    const NextStep = 'Call jo@corp.test, then send the contract';
    source.Opportunity[0].NextStep = NextStep;
    source.Opportunity[0].Name = NextStep;
    const short = targetWriteFieldsOf({
      name: 'Opportunity',
      createable: true,
      updateable: true,
      fields: [
        ID,
        text('Name', { idLookup: true, length: 50 }),
        text('NextStep', { length: 50 }),
        text('StageName'),
        KEY,
      ],
    });
    const describeTargetFields = async (name: string) =>
      name === 'Opportunity' ? short : TARGET[name];

    const simulated = await new SyncOrchestrator(deps({ describeTargetFields })).simulate(byName);
    const result = await run(byName, { describeTargetFields });

    for (const { anonymization } of [simulated, result]) {
      expect(anonymization?.textsCut).toEqual({ Opportunity: { NextStep: 1 } });
    }
    expect(target.rows('Opportunity')[0]?.NextStep).toMatch(
      /^Call [^\s@]+@example\.invalid, then send the$/,
    );
    expect(syncAnonymizationLines(simulated.anonymization!)).toContainEqual(
      expect.stringMatching(/^ {2}text that would be cut to .+: Opportunity\.NextStep \(1 /),
    );
    expect(syncAnonymizationLines(result.anonymization!)).toContainEqual(
      expect.stringMatching(/^ {2}text cut to .+: Opportunity\.NextStep \(1 record\(s\)\): /),
    );
    // One that fits, as every other run's, says nothing of them.
    expect((await run(byName)).anonymization).not.toHaveProperty('textsCut');
  });

  it('says before its first write what it leaves as read, whatever it holds, and nothing of a run that does not anonymize', async () => {
    const told: unknown[] = [];
    const onKeysToLeave = (keys: unknown) => {
      told.push(keys, target.rows('Contact').length);
    };
    await run(byName, { onKeysToLeave });
    expect(told).toEqual([
      {
        matched: { Contact: ['Ext_Id__c'], Opportunity: ['Name'] },
        matchedBefore: {},
        unique: {},
      },
      0,
    ]);

    told.length = 0;
    await run(byName, { onKeysToLeave, anonymization: { mode: 'standard' } });
    expect(told).toEqual([]);
  });

  it('names them in the run’s file, which its verification reads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-keys-'));
    try {
      const files = nodeSyncRunCreations(dir);
      const creations = files.recorder({
        runId: 'run-1',
        configId: byName.id,
        configName: byName.name,
        sourceOrgId: byName.sourceOrgId,
        targetOrgId: byName.targetOrgId,
      });
      await run(byName, { creations });
      await creations.end({ status: 'success' });

      expect((await files.get('run-1'))?.notAsRead?.Opportunity).toEqual({
        shortTexts: ['NextStep', 'StageName'],
        asRead: ['Name'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
