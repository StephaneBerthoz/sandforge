/**
 * A run in the mode everything writes in each text the name it writes on the
 * record of whoever the text names, a person or a company of its other
 * records: read ahead of its first write, those of a delta run that did not
 * change among them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import {
  SyncOrchestrator,
  type SourceRead,
  type SyncOrchestratorDeps,
} from './SyncOrchestrator.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { DataSync } from './DataSync.js';
import { SyncConfigStore } from './SyncConfigStore.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import {
  anonymizedWithOf,
  scopeFingerprint,
  type SyncDeltaStore,
  type SyncWatermark,
} from './SyncDelta.js';
import { syncAnonymizationLines } from './syncAnonymization.js';
import { textsOwedSaid } from './textsOwed.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { DeterministicPseudonymizer } from '../frozendataset/DeterministicPseudonymizer.js';
import { fingerprintOf } from '../frozendataset/FrozenSalt.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SALT = 'a-team-salt-of-sixteen-characters';
const pseudonyms = new DeterministicPseudonymizer(SALT);
const as = (generator: 'firstName' | 'lastName' | 'companyName', value: string): string =>
  String(pseudonyms.pseudonymize(generator, value));

type Row = Record<string, unknown>;

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const OLD = '2026-01-01T00:00:00.000Z';
const NEW = '2026-06-01T00:00:00.000Z';
const WATERMARK = '2026-03-01T00:00:00.000Z';
const LATER = '2026-06-02T00:00:00.000Z';

/**
 * The source: an account whose note names a contact, written before the
 * contact is; the contact, unchanged since the last run; a case of the
 * account, and a comment on it, which points at the case alone.
 */
const SOURCE = (): Record<string, Row[]> => ({
  Account: [
    {
      Id: fakeId('001', 1),
      Name: 'Orange Bleue',
      Description: 'Spoke to DUPONT Marie, Rose waters the garden.',
      SystemModstamp: NEW,
      Ext_Id__c: 'X-1',
    },
  ],
  Contact: [
    {
      Id: fakeId('003', 1),
      FirstName: 'Marie',
      LastName: 'Dupont',
      AccountId: fakeId('001', 1),
      SystemModstamp: OLD,
      Ext_Id__c: 'X-1',
    },
  ],
  Case: [
    {
      Id: fakeId('500', 1),
      Subject: 'Marie Dupont called',
      AccountId: fakeId('001', 1),
      SystemModstamp: NEW,
      Ext_Id__c: 'X-1',
    },
  ],
  CaseComment: [
    {
      Id: fakeId('00a', 1),
      ParentId: fakeId('500', 1),
      CommentBody: 'Orange Bleue pays, says Marie Dupont.',
      SystemModstamp: NEW,
      Ext_Id__c: 'X-1',
    },
  ],
});

const text = (name: string, type = 'string', length = 255) => ({
  name,
  type,
  length,
  createable: true,
});
const lookup = (name: string, to: string) => ({
  name,
  type: 'reference',
  createable: true,
  referenceTo: [to],
});

/** The target's describes. */
const TARGET: Record<string, TargetWriteFields> = Object.fromEntries(
  Object.entries({
    Account: [text('Name'), text('Description', 'textarea', 32_000)],
    Contact: [
      text('FirstName', 'string', 40),
      text('LastName', 'string', 80),
      text('AssistantName', 'string', 40),
      lookup('AccountId', 'Account'),
    ],
    Case: [
      text('Subject'),
      text('SuppliedName', 'string', 80),
      lookup('AccountId', 'Account'),
      lookup('Deal__c', 'Opportunity'),
    ],
    CaseComment: [text('CommentBody', 'textarea', 4000), lookup('ParentId', 'Case')],
    Opportunity: [text('Name', 'string', 120), lookup('AccountId', 'Account')],
  }).map(([name, fields]) => [
    name,
    targetWriteFieldsOf({
      name,
      fields: [...fields, { ...text('Ext_Id__c', 'string', 20), externalId: true, idLookup: true }],
    }),
  ]),
);

/** An object's describe with more texts of one line, and some of its fields described otherwise. */
const withTexts = (
  name: string,
  more: readonly string[],
  over: Record<string, { nillable?: boolean }> = {},
): TargetWriteFields =>
  targetWriteFieldsOf({
    name,
    fields: [...(TARGET[name].fields ?? []), ...more.map((each) => text(each))].map((field) => ({
      ...field,
      ...(field.name === 'Ext_Id__c' ? { externalId: true, idLookup: true } : {}),
      ...over[field.name],
    })),
  });

const objectConfig = (
  objectApiName: string,
  overrides?: Partial<SyncObjectConfig>,
): SyncObjectConfig => ({
  objectApiName,
  operation: 'upsert',
  externalIdField: 'Ext_Id__c',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...overrides,
});

const config = (
  objects = Object.keys(SOURCE()).map((name) => objectConfig(name)),
  overrides?: Partial<SyncConfig>,
): SyncConfig => ({
  id: 'config-1',
  name: 'Cases',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects,
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

/** The run's deps over the two orgs, what it wrote, and what it did, in order. */
function orgs({
  source = SOURCE(),
  mode = 'everything' as 'standard' | 'everything',
  refuse = undefined as string | undefined,
  /** The reads of the names that fail for a reason that may pass, once each, by the object they read. */
  dropped = [] as string[],
  /** The records the target holds, for a bidirectional run. */
  held = {} as Record<string, Row[]>,
} = {}) {
  const written: Record<string, Row[]> = {};
  /** The statements reading names, and the writes, in the order they came. */
  const did: string[] = [];
  const answer = (soql: string): { totalSize: number; records: Row[]; done: true } => {
    did.push(soql);
    const [, select, object] = /^SELECT (.*?) FROM (\w+)/.exec(soql)!;
    if (object === refuse) {
      throw Object.assign(new Error('No such column'), { errorCode: 'INVALID_FIELD' });
    }
    if (dropped.includes(object)) {
      dropped.splice(dropped.indexOf(object), 1);
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    const columns = select.split(', ');
    const [, by = 'Id', ids] = / WHERE (\w+) IN \((.*)\)$/.exec(soql) ?? [];
    const found = (source[object] ?? []).filter(
      (row) => ids === undefined || ids.includes(`'${String(row[by])}'`),
    );
    return {
      totalSize: found.length,
      records: found.map((row) =>
        Object.fromEntries(columns.map((column) => [column, row[column] ?? null])),
      ),
      done: true,
    };
  };
  const deps: SyncOrchestratorDeps = {
    dataSync: new DataSync({
      insert: async () => {
        throw new Error('not used');
      },
      update: async () => {
        throw new Error('not used');
      },
      upsert: async (objectApiName, _key, records) => {
        did.push(`write ${objectApiName}`);
        written[objectApiName] = records.map((record) => ({ ...record }));
        return records.map((_, at) => ({
          id: fakeId('0tg', at),
          success: true,
          errors: [],
          created: true,
        }));
      },
      delete: async () => [],
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: vi.fn(
      async (_org: string, { objectApiName }: SyncObjectConfig, read?: SourceRead) =>
        (source[objectApiName] ?? [])
          .filter((row) => !read?.changedSince || String(row.SystemModstamp) > read.changedSince)
          .map((row) => ({ ...row })),
    ),
    queryTarget: vi.fn(async (_org: string, { objectApiName }: SyncObjectConfig) =>
      (held[objectApiName] ?? []).map((row) => ({ ...row })),
    ),
    findInTarget: vi.fn(async () => new Map()),
    describeTargetFields: vi.fn(async (name: string) => TARGET[name]),
    anonymization: {
      mode,
      salt: async () => ({ salt: SALT, source: 'secretStorage' }),
      names: {
        describe: async (name) => {
          did.push(`describe ${name}`);
          return {
            fields: Object.keys(source[name]?.[0] ?? {}).map((field) => ({ name: field })),
          };
        },
        query: async (soql) => answer(soql),
        queryMore: async () => ({ records: [], done: true }),
      },
    },
  };
  return { deps, written, did };
}

/** What a delta run starts from: a watermark for each of its objects, and where it records the next. */
function deltaOf(run: SyncConfig): Pick<SyncOrchestratorDeps, 'deltaStore' | 'deltaReads'> & {
  record: ReturnType<typeof vi.fn>;
} {
  const anonymizedWith = anonymizedWithOf({
    saltFingerprint: fingerprintOf(SALT),
    saltSource: 'secretStorage',
  });
  const record = vi.fn();
  return {
    record,
    deltaStore: {
      load: () => ({
        kind: 'stored',
        state: {
          version: 1,
          entries: run.objects.map((object) => ({
            sourceOrgId: 'src-org',
            targetOrgId: 'tgt-org',
            objectApiName: object.objectApiName,
            watermark: WATERMARK,
            fingerprint: scopeFingerprint(run, object),
            recordedAt: WATERMARK,
            ...(anonymizedWith !== undefined ? { anonymizedWith } : {}),
          })),
        },
      }),
      record,
    } as unknown as SyncDeltaStore,
    deltaReads: {
      latestModstamp: async () => NEW,
      deletedRows: async () => ({ records: [], truncated: false }),
      heldInSource: async () => new Set(),
      targetIdsByKey: async () => new Map(),
    },
  };
}

const MARIE = { first: as('firstName', 'Marie'), last: as('lastName', 'Dupont') };
const ORANGE = as('companyName', 'Orange Bleue');

describe('SyncOrchestrator, the names of its other records in a text', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes in each text the name it writes on the record the text names, read before the first write', async () => {
    const { deps, written, did } = orgs();

    const result = await new SyncOrchestrator(deps).execute(config());

    expect(written.Contact[0]).toMatchObject({ FirstName: MARIE.first, LastName: MARIE.last });
    // The account goes in before the contact its note names.
    expect(written.Account[0].Description).toBe(
      `Spoke to ${MARIE.last} ${MARIE.first}, Rose waters the garden.`,
    );
    expect(written.Case[0].Subject).toBe(`${MARIE.first} ${MARIE.last} called`);
    // The company of the case the comment is on, one record further.
    expect(written.CaseComment[0].CommentBody).toBe(
      `${ORANGE} pays, says ${MARIE.first} ${MARIE.last}.`,
    );
    // The name fields alone, each object once, and all before the first write.
    const first = did.findIndex((each) => each.startsWith('write '));
    expect(did.slice(0, first).filter((each) => each.startsWith('SELECT'))).toEqual([
      'SELECT Id, Name FROM Account ORDER BY Id LIMIT 200001',
      'SELECT Id, FirstName, LastName FROM Contact ORDER BY Id LIMIT 200001',
    ]);
    expect(did.slice(first).filter((each) => !each.startsWith('write '))).toEqual([]);
    expect(result.anonymization?.namesInTexts).toEqual({
      people: 1,
      companies: 1,
      wholeTables: true,
      requests: did.slice(0, first).length,
    });
    expect(syncAnonymizationLines(result.anonymization!).join('\n')).toContain(
      '  texts read for the names read in the source: 1 people by first and last name, 1 company name(s)',
    );
    // Counts alone: no name read reaches what the run says.
    expect(JSON.stringify(result)).not.toMatch(/Marie|Dupont|Orange Bleue/i);
  });

  it('knows the assistant a contact names before the account whose text names her goes in, in no request more', async () => {
    const source = SOURCE();
    source.Contact[0].AssistantName = 'Rosalie Marchand';
    source.Account[0].Description = 'Call Rosalie Marchand first.';
    const { deps, written, did } = orgs({ source });

    await new SyncOrchestrator(deps).execute(config());

    const assistant = String(written.Contact[0].AssistantName);
    expect(assistant).not.toContain('Marchand');
    expect(written.Account[0].Description).toBe(`Call ${assistant} first.`);
    expect(did.filter((each) => each.startsWith('SELECT'))).toEqual([
      'SELECT Id, Name FROM Account ORDER BY Id LIMIT 200001',
      'SELECT Id, FirstName, LastName, AssistantName FROM Contact ORDER BY Id LIMIT 200001',
    ]);
  });

  it('writes in any text the name of someone who wrote in, whose address says it is theirs, on a delta run too', async () => {
    const written = async (mode: 'full' | 'delta'): Promise<Record<string, Row[]>> => {
      const source = SOURCE();
      source.Account[0].Description = 'Zoe Bell asked the Help Desk.';
      source.Case = [
        ['Zoe Bell', 'zoe.bell@mail.example'],
        ['Help Desk', 'help.desk@mail.example'],
      ].map(([SuppliedName, SuppliedEmail], n) => ({
        ...source.Case[0],
        Id: fakeId('500', n + 1),
        SuppliedName,
        SuppliedEmail,
        SystemModstamp: OLD,
        Ext_Id__c: `X-${n}`,
      }));
      const run = config(undefined, { mode });
      const { deps, written: rows, did } = orgs({ source });
      const delta = mode === 'delta' ? deltaOf(run) : {};
      const result = await new SyncOrchestrator({ ...deps, ...delta }).execute(run);
      expect(did).toContain(
        'SELECT Id, SuppliedName, SuppliedEmail FROM Case ORDER BY Id LIMIT 200001',
      );
      expect(result.anonymization?.namesInTexts?.sendersApart).toBe(1);
      return rows;
    };

    const full = await written('full');
    const zoe = String(full.Case[0].SuppliedName);
    expect(zoe).not.toMatch(/Zoe|Bell/);
    expect(full.Account[0].Description).toBe(`${zoe} asked the Help Desk.`);
    // The cases did not change since: the text that names one of them did.
    const delta = await written('delta');
    expect(delta.Case).toBeUndefined();
    expect(delta.Account[0].Description).toBe(full.Account[0].Description);
  });

  it('writes the name and the number a contact gave on their case as those of their record, and a name of nobody for anyone else', async () => {
    const source = SOURCE();
    const phone = '+33 1 23 45 67 81';
    source.Contact = Array.from({ length: 60 }, (_, n) => ({
      ...source.Contact[0],
      Id: fakeId('003', n + 1),
      FirstName: `Marie${'abcdefghij'[n % 10]}`,
      LastName: `Dupont${'abcdefghij'[Math.floor(n / 10)]}${'abcdefghij'[n % 10]}`,
      Phone: n === 0 ? phone : null,
      Ext_Id__c: `X-${n}`,
    }));
    const marie = `${String(source.Contact[0].FirstName)} ${String(source.Contact[0].LastName)}`;
    source.Case = [
      [marie, '01 23 45 67 81'],
      ['Robin Hale', '01 23 45 67 99'],
    ].map(([SuppliedName, SuppliedPhone], n) => ({
      ...source.Case[0],
      Id: fakeId('500', n + 1),
      ContactId: fakeId('003', 1),
      SuppliedName,
      SuppliedPhone,
      Ext_Id__c: `X-${n}`,
    }));
    const { deps, written } = orgs({ source });
    const phoned: Record<string, string[]> = { Contact: ['Phone'], Case: ['SuppliedPhone'] };
    await new SyncOrchestrator({
      ...deps,
      describeTargetFields: async (name: string) =>
        phoned[name] ? withTexts(name, phoned[name]) : TARGET[name],
    }).execute(config([objectConfig('Contact'), objectConfig('Case')]));

    const [contact] = written.Contact;
    const [hers, robins] = written.Case;
    expect(hers.SuppliedName).toBe(`${String(contact.FirstName)} ${String(contact.LastName)}`);
    expect(hers.SuppliedPhone).toBe(contact.Phone);
    // Drawn among the last names of the run, it was the name of one of its contacts.
    const names = written.Contact.flatMap((row) => [row.FirstName, row.LastName]);
    expect(robins.SuppliedName).toMatch(/^user-[0-9a-f]{8}$/);
    expect(names).not.toContain(robins.SuppliedName);
    expect(robins.SuppliedPhone).not.toBe(contact.Phone);
  });

  it('reads on a delta run the names of the people who did not change, under the filter of the object', async () => {
    const { deps, written, did } = orgs();
    const run = config(
      [
        objectConfig('Account'),
        objectConfig('Contact', { where: "LastName != 'Martin'" }),
        objectConfig('Case'),
      ],
      { mode: 'delta' },
    );
    const { deltaStore, deltaReads, record } = deltaOf(run);
    const result = await new SyncOrchestrator({ ...deps, deltaStore, deltaReads }).execute(run);

    // The contact did not change: nothing of it is written, its name is known.
    expect(written.Contact).toBeUndefined();
    expect(written.Account[0].Description).toBe(
      `Spoke to ${MARIE.last} ${MARIE.first}, Rose waters the garden.`,
    );
    expect(written.Case[0].Subject).toBe(`${MARIE.first} ${MARIE.last} called`);
    expect(did).toContain(
      "SELECT Id, FirstName, LastName FROM Contact WHERE (LastName != 'Martin') ORDER BY Id LIMIT 200001",
    );
    expect(result.anonymization?.noRows).toEqual(['Contact']);
    expect(result.status).toBe('success');
    expect(record).toHaveBeenCalled();
  });

  it('reads each object whole once after a run of 1.94.1, for its new rules and the names together, and what changed from then on', async () => {
    const { deps, written } = orgs();
    const run = config([objectConfig('Account'), objectConfig('Contact')], { mode: 'delta' });
    // What 1.91.0 to 1.94.1 recorded: their fields and phones, and no name of another record.
    let entries: SyncWatermark[] = run.objects.map((object) => ({
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objectApiName: object.objectApiName,
      watermark: WATERMARK,
      fingerprint: scopeFingerprint(run, object),
      recordedAt: WATERMARK,
      anonymizedWith: `${fingerprintOf(SALT)}+shorttexts`,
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
    const reads = async (): Promise<Array<[string, string | undefined]>> => {
      const result = await new SyncOrchestrator({
        ...deps,
        deltaStore,
        deltaReads: {
          latestModstamp: async () => NEW,
          deletedRows: async () => ({ records: [], truncated: false }),
          heldInSource: async () => new Set(),
          targetIdsByKey: async () => new Map(),
        },
      }).execute(run);
      return result.objectResults.map(({ delta }) => [String(delta?.read), delta?.reason]);
    };

    expect(await reads()).toEqual([
      ['full', 'anonymization_rule_changed'],
      ['full', 'anonymization_rule_changed'],
    ]);
    // The contact, unchanged since that run, among them.
    expect(written.Contact[0]).toMatchObject({ FirstName: MARIE.first });
    expect(await reads()).toEqual([
      ['delta', undefined],
      ['delta', undefined],
    ]);
  });

  it('writes in the name of an opportunity the name it writes on its account, the rest kept', async () => {
    const source = SOURCE();
    source.Opportunity = [
      {
        Id: fakeId('006', 1),
        Name: 'Orange Bleue - renouvellement',
        AccountId: fakeId('001', 1),
        Ext_Id__c: 'X-1',
      },
      {
        Id: fakeId('006', 2),
        Name: 'Orange Bleue - renouvellement',
        AccountId: null,
        Ext_Id__c: 'X-2',
      },
    ];
    const objects = [objectConfig('Account'), objectConfig('Opportunity')];
    const { deps, written } = orgs({ source });
    await new SyncOrchestrator(deps).execute(config(objects));

    expect(written.Opportunity.map(({ Name }) => Name)).toEqual([
      `${ORANGE} - renouvellement`,
      // Tied to no account.
      'Orange Bleue - renouvellement',
    ]);

    const standard = orgs({ source, mode: 'standard' });
    await new SyncOrchestrator(standard.deps).execute(config(objects));
    expect(standard.written.Opportunity[0].Name).toBe('Orange Bleue - renouvellement');
  });

  it('writes it too where a text names the account without its legal form, and not in a word like it', async () => {
    const source = SOURCE();
    source.Account = [
      {
        Id: fakeId('001', 1),
        Name: 'Lumiere Fictive SAS',
        Description: 'Lumiere Fictive a signé.',
        SystemModstamp: NEW,
        Ext_Id__c: 'X-1',
      },
      { Id: fakeId('001', 2), Name: 'Orange SA', SystemModstamp: NEW, Ext_Id__c: 'X-2' },
    ];
    source.Opportunity = [
      ['Lumiere Fictive - renouvellement', fakeId('001', 1)],
      ['Lumiere Fictive - renouvellement', null],
      ['Orange box, an orange box', fakeId('001', 2)],
    ].map(([Name, AccountId], n) => ({
      Id: fakeId('006', n + 1),
      Name,
      AccountId,
      Ext_Id__c: `X-${n + 1}`,
    }));
    const { deps, written } = orgs({ source });
    await new SyncOrchestrator(deps).execute(
      config([objectConfig('Account'), objectConfig('Opportunity')]),
    );

    const lumiere = as('companyName', 'Lumiere Fictive SAS');
    expect(written.Account[0].Description).toBe(`${lumiere} a signé.`);
    expect(written.Opportunity.map(({ Name }) => Name)).toEqual([
      `${lumiere} - renouvellement`,
      'Lumiere Fictive - renouvellement',
      'Orange box, an orange box',
    ]);
  });

  it('writes the name the mapping writes, of the field it reads, and leaves out an object it deletes', async () => {
    const source = SOURCE();
    source.Contact = [
      {
        Id: fakeId('003', 1),
        Prenom__c: 'Marie',
        LastName: 'Dupont',
        SystemModstamp: OLD,
        Ext_Id__c: 'X-1',
      },
    ];
    const { deps, written, did } = orgs({ source });

    await new SyncOrchestrator(deps).execute(
      config([
        objectConfig('Case'),
        objectConfig('Contact', {
          fieldMappings: [
            {
              sourceField: 'Prenom__c',
              targetField: 'FirstName',
              type: 'transform',
              transformRules: [{ type: 'uppercase', config: {} }],
            },
          ],
        }),
        objectConfig('Account', { operation: 'delete' }),
      ]),
    );

    expect(did.filter((each) => each.startsWith('SELECT'))).toEqual([
      'SELECT Id, Prenom__c, LastName FROM Contact ORDER BY Id LIMIT 200001',
      // The company its cases are about, which their texts may say.
      `SELECT Id, Name FROM Account WHERE Id IN ('${fakeId('001', 1)}')`,
    ]);
    const { FirstName, LastName } = written.Contact[0];
    expect(FirstName).toBe(as('firstName', 'MARIE'));
    expect(written.Case[0].Subject).toBe(`${String(FirstName)} ${String(LastName)} called`);
  });

  it('asks the source for no name when a delta run has nothing to write, and for them all with its first record to', async () => {
    const source = SOURCE();
    for (const rows of Object.values(source)) for (const row of rows) row.SystemModstamp = OLD;
    const run = config(undefined, { mode: 'delta' });
    const still = orgs({ source });
    const { deltaStore, deltaReads } = deltaOf(run);

    const nothing = await new SyncOrchestrator({ ...still.deps, deltaStore, deltaReads }).execute(
      run,
    );
    expect(still.did).toEqual([]);
    expect(nothing.status).toBe('success');
    expect(nothing.anonymization?.namesInTexts).toBeUndefined();
    const simulated = await new SyncOrchestrator({
      ...still.deps,
      deltaStore,
      deltaReads,
    }).simulate(run);
    expect(still.did).toEqual([]);
    expect(simulated.anonymization?.namesInTexts).toBeUndefined();

    source.Case[0].SystemModstamp = NEW;
    const one = orgs({ source });
    const wrote = await new SyncOrchestrator({ ...one.deps, deltaStore, deltaReads }).execute(run);
    expect(one.written.Case[0].Subject).toBe(`${MARIE.first} ${MARIE.last} called`);
    expect(wrote.anonymization?.namesInTexts).toMatchObject({ people: 1, companies: 1 });
  });

  it('says whose names it read: under its filter, those of the records it copies alone, and of a delta run the others too', async () => {
    const source = SOURCE();
    source.Contact[0].SystemModstamp = OLD;
    const filtered = config(undefined, {});
    filtered.objects = filtered.objects.map((object) => ({ ...object, where: "Name != 'x'" }));
    const lines = async (run: SyncConfig, over: Partial<SyncOrchestratorDeps> = {}) => {
      const { deps } = orgs({ source });
      const done = await new SyncOrchestrator({ ...deps, ...over }).execute(run);
      const dry = await new SyncOrchestrator({ ...deps, ...over }).simulate(run);
      expect(done.anonymization?.namesInTexts?.people).toBe(1);
      return [done, dry].map(({ anonymization }) =>
        syncAnonymizationLines(anonymization!).join('\n'),
      );
    };

    for (const said of await lines(filtered)) {
      expect(said).toContain('for the names of the run: 1 people');
      expect(said).toContain('the name of someone the run does not copy');
    }
    // Read under the same filter with no watermark: the contact that did not change too.
    const delta = { ...filtered, mode: 'delta' as const };
    for (const said of await lines(delta, deltaOf(delta))) {
      expect(said).toContain('for the names read in the source: 1 people');
      expect(said).toContain('those of records the run does not copy included');
    }
  });

  /** A case that did not change, with the account it is on and the name it was opened under, and two comments that did. */
  const commented = (): Record<string, Row[]> => {
    const source = SOURCE();
    source.Account[0].SystemModstamp = OLD;
    source.Case[0] = { ...source.Case[0], SuppliedName: 'Zoe Bell', SystemModstamp: OLD };
    source.CaseComment = [1, 2].map((n) => ({
      ...source.CaseComment[0],
      Id: fakeId('00a', n),
      CommentBody: 'Orange Bleue pays, says Marie Dupont to Zoe Bell.',
      Ext_Id__c: `X-${n}`,
    }));
    return source;
  };
  const BY_ID = `SELECT Id, SuppliedName, AccountId FROM Case WHERE Id IN ('${fakeId('500', 1)}')`;

  it('writes in a comment that alone changed what a full run writes: its case is read by its id, once', async () => {
    const full = orgs({ source: commented() });
    await new SyncOrchestrator(full.deps).execute(config());
    const said = full.written.CaseComment[0].CommentBody;
    expect(said).not.toMatch(/Orange|Dupont|Bell/);
    // Every case read with its own rows: no request more.
    expect(full.did).not.toContain(BY_ID);

    const { deps, written, did } = orgs({ source: commented() });
    const run = config(undefined, { mode: 'delta' });
    const { deltaStore, deltaReads } = deltaOf(run);
    const result = await new SyncOrchestrator({ ...deps, deltaStore, deltaReads }).execute(run);

    expect(Object.keys(written)).toEqual(['CaseComment']);
    expect(written.CaseComment.map((row) => row.CommentBody)).toEqual([said, said]);
    expect(did.filter((each) => each === BY_ID)).toHaveLength(1);
    expect(result.status).toBe('success');
    expect(result.anonymization?.namesInTexts?.requests).toBe(
      did.filter((each) => !each.startsWith('write ')).length,
    );
  });

  it('ends partial when the source refuses their case, the watermark of the comments recorded all the same', async () => {
    const { deps, written } = orgs({ source: commented(), refuse: 'Case' });
    const run = config(undefined, { mode: 'delta' });
    const { deltaStore, deltaReads, record } = deltaOf(run);

    const result = await new SyncOrchestrator({ ...deps, deltaStore, deltaReads }).execute(run);

    expect(written.CaseComment).toHaveLength(2);
    expect(result.anonymization?.namesInTexts?.unread).toEqual([
      { objectApiName: 'Case', code: 'INVALID_FIELD', next: 'changed' },
    ]);
    expect(result.status).toBe('partial');
    expect(JSON.stringify(record.mock.calls)).toContain('"objectApiName":"CaseComment"');
  });

  it('ends partial, its watermarks recorded, when the source does not show the case of a comment, or the account of a case', async () => {
    const unseen = commented();
    for (const row of unseen.Case) row.Id = fakeId('500', 9);
    const hidden = commented();
    for (const row of hidden.Case) delete row.AccountId;
    for (const [source, code] of [
      [unseen, 'RECORD_NOT_VISIBLE'],
      [hidden, 'LOOKUP_NOT_VISIBLE'],
    ] as const) {
      const next = runsOf(orgs({ source }));
      const first = await next();
      expect(first).toMatchObject({
        wrote: 2,
        status: 'partial',
        unread: [{ objectApiName: 'Case', code, next: 'changed' }],
      });
      expect(await next()).toMatchObject({ wrote: 0, status: 'success' });
    }
  });

  it('asks again for the names a dropped connection kept from it, and ends a success', async () => {
    vi.useFakeTimers();
    const { deps, written } = orgs({ dropped: ['Contact', 'Contact'] });

    const run = new SyncOrchestrator(deps).execute(config());
    await vi.runAllTimersAsync();
    const result = await run;

    expect(written.Account[0].Description).toBe(
      `Spoke to ${MARIE.last} ${MARIE.first}, Rose waters the garden.`,
    );
    expect(result.status).toBe('success');
    expect(result.anonymization?.namesInTexts?.unread).toBeUndefined();
  });

  /**
   * The runs one after the other of a saved delta configuration, whose
   * watermarks its store keeps, each from {@link WATERMARK} at first: what
   * each wrote, how it ended, and what it says of the names it did not read.
   */
  function runsOf(
    { deps, written }: Pick<ReturnType<typeof orgs>, 'deps' | 'written'>,
    run = config(undefined, { mode: 'delta' }),
  ) {
    const kept = new Map<string, unknown>();
    const store = new SyncConfigStore({
      get: (key: string) => kept.get(key),
      set: (key: string, value: unknown) => void kept.set(key, value),
    } as unknown as ConfigStore);
    store.save(run);
    const first = deltaOf(run).deltaStore!.load(run.id);
    if (first?.kind === 'stored') {
      for (const entry of first.state.entries) store.recordWatermark(run.id, entry);
    }
    const orchestrator = () =>
      new SyncOrchestrator({
        ...deps,
        deltaStore: store.deltaStore(),
        // Past what every record carries, and the five minutes a run reads again.
        deltaReads: { ...deltaOf(run).deltaReads!, latestModstamp: async () => LATER },
      });
    const next = async (as: SyncConfig = run) => {
      for (const object of Object.keys(written)) delete written[object];
      const result = await orchestrator().execute(as);
      return {
        wrote: Object.values(written).reduce((sum, rows) => sum + rows.length, 0),
        status: result.status,
        unread: result.anonymization?.namesInTexts?.unread,
        said: syncAnonymizationLines(result.anonymization!).join('\n'),
        owed: textsOwedSaid(result.objectResults),
      };
    };
    return Object.assign(next, {
      store,
      simulated: async () => textsOwedSaid((await orchestrator().simulate(run)).objects),
    });
  }
  /** Has the source answer the reads of an object's names by an error, until told otherwise. */
  function failing(deps: SyncOrchestratorDeps, object: string, errorCode: string) {
    const names = deps.anonymization!.names!;
    const { query } = names;
    const state = { fails: true };
    names.query = async (soql) => {
      if (state.fails && soql.includes(` FROM ${object} `)) {
        throw Object.assign(new Error('not answered'), { errorCode });
      }
      return query(soql);
    };
    return state;
  }

  it('writes the records of a delta run once when the source refuses their names for good, and says how to have the texts written again', async () => {
    const source = SOURCE();
    source.Case = Array.from({ length: 3000 }, (_, at) => ({
      ...source.Case[0],
      Id: fakeId('500', at + 1),
      Ext_Id__c: `X-${at + 1}`,
    }));
    source.Contact[0].SystemModstamp = NEW;
    const next = runsOf(orgs({ source, refuse: 'Contact' }));

    const first = await next();
    const wrote = [first.wrote, (await next()).wrote, (await next()).wrote, (await next()).wrote];
    expect(wrote).toEqual([3003, 0, 0, 0]);
    expect(first).toMatchObject({
      status: 'partial',
      unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD', next: 'changed' }],
    });
    expect(first.said).toContain('Contact: the next run reads only what changed since this one');
    expect(first.said).toContain('"Run full next time"');
  });

  it('reads the same records again, once, after names the org could not give for a while', async () => {
    const run = orgs();
    const quota = failing(run.deps, 'Contact', 'REQUEST_LIMIT_EXCEEDED');
    const next = runsOf(run);

    const first = await next();
    expect(first).toMatchObject({
      wrote: 3,
      status: 'partial',
      unread: [{ objectApiName: 'Contact', code: 'REQUEST_LIMIT_EXCEEDED', next: 'again' }],
    });
    expect(first.said).toContain('Contact: the failure may pass, so the next run reads the same');

    quota.fails = false;
    expect(await next()).toMatchObject({ wrote: 3, status: 'success', unread: undefined });
    expect(run.written.Account[0].Description).toBe(
      `Spoke to ${MARIE.last} ${MARIE.first}, Rose waters the garden.`,
    );
    expect(await next()).toMatchObject({ wrote: 0, status: 'success' });
  });

  it('does not read them a third time when the names of the same object fail again', async () => {
    const run = orgs();
    failing(run.deps, 'Contact', 'QUERY_TIMEOUT');
    const next = runsOf(run);

    expect(await next()).toMatchObject({
      wrote: 3,
      status: 'partial',
      unread: [{ next: 'again' }],
    });
    expect(await next()).toMatchObject({
      wrote: 3,
      status: 'partial',
      unread: [{ next: 'changed' }],
    });
    expect(await next()).toMatchObject({ wrote: 0, status: 'success' });
  });

  it('says at each run, a simulation too, the texts earlier ones left out, until one reads the objects whole with the names', async () => {
    const run = orgs();
    const access = failing(run.deps, 'Contact', 'INVALID_FIELD');
    const next = runsOf(run);

    // The run that leaves them out says so itself, and how to have them written.
    expect(await next()).toMatchObject({ status: 'partial', owed: undefined });
    const later = await next();
    expect(later).toMatchObject({ wrote: 0, status: 'success' });
    expect(later.owed).toMatch(
      /^texts of Account, Case, CaseComment that may say a name of Contact are not written since \d{4}-/,
    );
    expect(later.owed).toContain('give the user read access to Contact');
    expect(await next.simulated()).toBe(later.owed);

    // Access given is not enough: the records did not change, and are not read again.
    access.fails = false;
    expect(await next()).toMatchObject({ wrote: 0, owed: later.owed });

    next.store.clearDelta('config-1');
    expect(await next()).toMatchObject({ wrote: 4, status: 'success', owed: undefined });
    expect(run.written.Case[0].Subject).toBe(`${MARIE.first} ${MARIE.last} called`);
    expect(await next()).toMatchObject({ wrote: 0, owed: undefined });
  });

  it('says it no more once the configuration, set to full, wrote them', async () => {
    const run = orgs();
    const access = failing(run.deps, 'Contact', 'INVALID_FIELD');
    const next = runsOf(run);
    const whole = config(undefined, { mode: 'full' });
    await next();

    // Without the names, a full run leaves them out again.
    expect(await next(whole)).toMatchObject({ wrote: 4, status: 'partial' });
    expect((await next()).owed).toContain('texts of Account, Case, CaseComment');

    access.fails = false;
    expect(await next(whole)).toMatchObject({ wrote: 4, status: 'success' });
    expect(await next()).toMatchObject({ wrote: 0, status: 'success', owed: undefined });
  });

  it('leaves what a colleague changed in the target after a run whose names were refused', async () => {
    const held = { Case: [{ Id: fakeId('0tg', 1), Ext_Id__c: 'X-1', Subject: 'Old' }] };
    const run = orgs({ refuse: 'Contact', held });
    const next = runsOf(
      run,
      config(undefined, {
        mode: 'delta',
        direction: 'bidirectional',
        conflictStrategy: 'source_wins',
      }),
    );
    expect(await next()).toMatchObject({ status: 'partial' });

    held.Case[0].Subject = 'Solved, says the colleague';
    expect(await next()).toMatchObject({ wrote: 0, status: 'success' });
  });

  it('is whole without an object the target does not describe, that holds no name and no text points at', async () => {
    const source = SOURCE();
    source.Opportunity = [];
    const { deps } = orgs({ source });
    const objects = ['Opportunity', ...Object.keys(SOURCE())].map((name) => objectConfig(name));
    const undescribed = { ...TARGET.Opportunity, fields: [] };
    deps.describeTargetFields = vi.fn(async (name: string) =>
      name === 'Opportunity' ? undescribed : TARGET[name],
    );

    const alone = await new SyncOrchestrator(deps).execute(config(objects));
    expect(alone.status).toBe('success');
    expect(alone.anonymization?.namesInTexts?.unread).toBeUndefined();

    // A case that points at one may name the account it is on.
    source.Case[0].Deal__c = fakeId('006', 1);
    const pointed = await new SyncOrchestrator(deps).execute(config(objects));
    expect(pointed.status).toBe('partial');
    expect(pointed.anonymization?.namesInTexts?.unread).toMatchObject([
      { objectApiName: 'Opportunity' },
    ]);
  });

  it('writes no text of a bidirectional run over one the target holds when a name was not read, and says how many', async () => {
    const source = SOURCE();
    source.Account.push({
      ...source.Account[0],
      Id: fakeId('001', 2),
      Name: 'Pomme Verte',
      Ext_Id__c: 'X-2',
    });
    const both = config([objectConfig('Account'), objectConfig('Contact')], {
      direction: 'bidirectional',
    });
    const anonymized = `Spoke to ${MARIE.last} ${MARIE.first}, Rose waters the garden.`;
    const held = {
      Account: [{ Id: fakeId('0tg', 1), Ext_Id__c: 'X-1', Name: 'Old', Description: anonymized }],
    };
    const { deps, written } = orgs({ source, refuse: 'Contact', held });

    const result = await new SyncOrchestrator(deps).execute(both);

    const [kept, added] = written.Account;
    // Its other fields go in, by the strategy; so does the record it adds.
    expect(kept).toMatchObject({ Name: ORANGE });
    expect(kept).not.toHaveProperty('Description');
    expect(added.Name).toBe(as('companyName', 'Pomme Verte'));
    expect(added).not.toHaveProperty('Description');
    expect(result.status).toBe('partial');
    expect(result.anonymization?.namesInTexts?.textsLeft).toBe(2);
    expect(syncAnonymizationLines(result.anonymization!).join('\n')).toContain(
      '2 text(s) not written',
    );

    // Every name read, the same run settles the text as any field.
    const whole = orgs({ source, held });
    const settled = await new SyncOrchestrator(whole.deps).execute(both);
    expect(settled.status).toBe('success');
    expect(whole.written.Account[0].Description).toBe(anonymized);
    expect(settled.anonymization?.namesInTexts).not.toHaveProperty('textsLeft');
  });

  it('leaves out of a one-way run the texts that may say a name the source refused, says how many, and ends partial', async () => {
    const source = SOURCE();
    source.Case[0].Reference__c = 'REF-2026-0042';
    source.Case[0].Tier__c = 'Gold';
    const { deps, written } = orgs({ source, refuse: 'Contact' });
    deps.describeTargetFields = vi.fn(async (name: string) =>
      name === 'Case' ? withTexts('Case', ['Reference__c', 'Tier__c']) : TARGET[name],
    );

    const result = await new SyncOrchestrator(deps).execute(config());

    // The rest of each record goes in: the target keeps the text it has, or a new record has none.
    expect(written.Account[0]).toMatchObject({ Name: ORANGE });
    expect(written.Account[0]).not.toHaveProperty('Description');
    expect(written.Case[0]).not.toHaveProperty('Subject');
    expect(written.CaseComment[0]).not.toHaveProperty('CommentBody');
    // One word is no first and last name: a code and a tier stay whole.
    expect(written.Case[0]).toMatchObject({ Reference__c: 'REF-2026-0042', Tier__c: 'Gold' });
    expect(result.anonymization?.namesInTexts).toMatchObject({
      unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
      textsLeft: 3,
    });
    const said = syncAnonymizationLines(result.anonymization!).join('\n');
    expect(said).toContain('names not read: Contact (INVALID_FIELD)');
    expect(said).toContain('3 text(s) not written');
    expect(result.status).toBe('partial');
  });

  it('writes a token in a text the target requires on a record the run creates alone, and asks the target which it holds', async () => {
    for (const { operation, inTarget, subject } of [
      { operation: 'insert', inTarget: new Map(), subject: '[REDACTED]' },
      { operation: 'upsert', inTarget: new Map(), subject: '[REDACTED]' },
      { operation: 'upsert', inTarget: new Map([['x-1', 1]]), subject: undefined },
      { operation: 'update', inTarget: new Map(), subject: undefined },
    ] as const) {
      const { deps, written } = orgs({ refuse: 'Contact' });
      deps.describeTargetFields = vi.fn(async (name: string) =>
        name === 'Case' ? withTexts('Case', [], { Subject: { nillable: false } }) : TARGET[name],
      );
      deps.findInTarget = vi.fn(async () => inTarget);
      const creates = deps.dataSync;
      vi.spyOn(creates, 'write').mockImplementation(async (object, records) => {
        written[object.objectApiName] = records;
        return {
          outcomes: records.map(() => ({ success: true, errors: [] })),
          notes: [],
          currencies: [],
          lookupsLeftOut: [],
        };
      });
      vi.spyOn(creates, 'sync').mockImplementation(async (object, records) => {
        written[object.objectApiName] = records;
        return {
          objectApiName: object.objectApiName,
          operation: object.operation,
          processed: records.length,
          success: records.length,
          failed: 0,
          skipped: 0,
          conflictCount: 0,
          errors: [],
        };
      });

      await new SyncOrchestrator(deps).execute(
        config([objectConfig('Contact'), objectConfig('Case', { operation })]),
      );

      expect(written.Case[0].Subject, `${operation} ${inTarget.size}`).toBe(subject);
      expect(deps.findInTarget).toHaveBeenCalledTimes(operation === 'upsert' ? 1 : 0);
    }
  });

  it('gives the token to the records a match on fields does not find, in the run as in its simulation', async () => {
    const source = SOURCE();
    source.Case[0].Reference__c = 'first';
    source.Case.push({ ...source.Case[0], Id: fakeId('500', 2), Reference__c: 'second' });
    const run = config([
      objectConfig('Contact'),
      objectConfig('Case', { externalIdField: undefined, matchKey: ['Reference__c'] }),
    ]);
    const { deps } = orgs({ source, refuse: 'Contact' });
    const described = withTexts('Case', ['Reference__c'], { Subject: { nillable: false } });
    const describeTargetFields = vi.fn(async (name: string) =>
      name === 'Case' ? described : TARGET[name],
    );
    const written: Record<string, Row[]> = {};
    const write = (operation: string) => async (_object: string, records: Row[]) => {
      written[operation] = records.map((record) => ({ ...record }));
      return records.map((_, at) => ({ id: fakeId('0tg', at), success: true, errors: [] }));
    };
    deps.describeTargetFields = describeTargetFields;
    deps.queryTargetRows = async (soql) =>
      / FROM Case WHERE /.test(soql) ? [{ Id: fakeId('500', 77), Reference__c: 'first' }] : [];
    deps.dataSync = new DataSync({
      insert: write('insert'),
      update: write('update'),
      upsert: async (object, _key, records) => write('upsert')(object, records),
      delete: async () => [],
      describeTargetFields,
    });

    const orchestrator = new SyncOrchestrator(deps);
    const simulated = await orchestrator.simulate(run);
    await orchestrator.execute(run);

    expect(simulated.objects.find((each) => each.objectApiName === 'Case')).toMatchObject({
      insert: 1,
      update: 1,
      refused: 0,
    });
    expect(written.update[0]).toMatchObject({ Id: fakeId('500', 77) });
    expect(written.update[0]).not.toHaveProperty('Subject');
    expect(written.insert[0]).toMatchObject({ Reference__c: 'second', Subject: '[REDACTED]' });
  });

  it('leaves out the texts about a record the user does not see alone, and those of a comment on it', async () => {
    const source = SOURCE();
    source.Case.push({ ...source.Case[0], Id: fakeId('500', 2), Ext_Id__c: 'X-2' });
    source.CaseComment = [
      { ...source.CaseComment[0], ParentId: fakeId('500', 9) },
      { ...source.CaseComment[0], Id: fakeId('00a', 2), Ext_Id__c: 'X-2' },
    ];
    const { deps, written } = orgs({ source });

    const result = await new SyncOrchestrator(deps).execute(config());

    expect(result.anonymization?.namesInTexts).toMatchObject({
      unread: [{ objectApiName: 'Case', code: 'RECORD_NOT_VISIBLE' }],
      textsLeft: 1,
    });
    expect(written.Case.map((row) => row.Subject)).toEqual([
      `${MARIE.first} ${MARIE.last} called`,
      `${MARIE.first} ${MARIE.last} called`,
    ]);
    expect(written.CaseComment[0]).not.toHaveProperty('CommentBody');
    expect(written.CaseComment[1].CommentBody).toBe(
      `${ORANGE} pays, says ${MARIE.first} ${MARIE.last}.`,
    );
  });

  it('reads by its id no parent account the run read itself, though it holds no text', async () => {
    const source = SOURCE();
    const [parent, elsewhere] = [fakeId('001', 2), fakeId('001', 3)];
    const [child] = source.Account;
    source.Account = [
      { ...child, ParentId: parent },
      { ...child, Id: fakeId('001', 4), ParentId: elsewhere, Ext_Id__c: 'X-4' },
      { ...child, Id: parent, Name: 'Bleue Holding', Description: null, Ext_Id__c: 'X-2' },
    ];
    const { deps, did } = orgs({ source });
    const account = targetWriteFieldsOf({
      name: 'Account',
      fields: [
        ...(TARGET.Account.fields ?? []),
        lookup('ParentId', 'Account'),
        { ...text('Ext_Id__c', 'string', 20), externalId: true, idLookup: true },
      ],
    });
    deps.describeTargetFields = async (name) => (name === 'Account' ? account : TARGET[name]);

    await new SyncOrchestrator(deps).execute(config([objectConfig('Account')]));

    // The one the run did not read alone.
    const byId = did.filter((soql) => / FROM Account WHERE Id IN /.test(soql));
    expect(byId).toHaveLength(1);
    expect(byId[0]).toContain(elsewhere);
    expect(byId[0]).not.toContain(parent);
  });

  it('asks the source for no field it does not show, says whose names it cannot read whole, and ends partial', async () => {
    const source = SOURCE();
    delete source.Contact[0].FirstName;
    const { deps, did } = orgs({ source });

    const result = await new SyncOrchestrator(deps).execute(config([objectConfig('Contact')]));

    // One record, to know the run copies someone, and no name.
    expect(did.filter((each) => each.startsWith('SELECT'))).toEqual([
      'SELECT Id FROM Contact ORDER BY Id LIMIT 1',
    ]);
    expect(result.anonymization?.namesInTexts?.unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_FIELD' },
    ]);
    expect(syncAnonymizationLines(result.anonymization!).join('\n')).toContain(
      'Give them Read access to both (field-level security)',
    );
    expect(result.status).toBe('partial');
  });

  /** A run over the contact, one or both of its names written by a mapping of its own. */
  const mappedNames = async (...fieldMappings: SyncObjectConfig['fieldMappings']) => {
    const { deps, written, did } = orgs();
    const result = await new SyncOrchestrator(deps).execute(
      config([
        objectConfig('Account'),
        objectConfig('Contact', { fieldMappings }),
        objectConfig('Case'),
      ]),
    );
    return { result, written, did };
  };

  it.each([
    ['FirstName', 'constant', 'Test'],
    ['LastName', 'constant', 'Test'],
    ['FirstName', 'formula', '{FirstName} (copy)'],
    ['LastName', 'formula', 'Contact {Ext_Id__c}'],
  ] as const)(
    'looks for the people whose %s a %s writes by the name the source holds, and ends in success',
    async (targetField, type, sourceField) => {
      const { result, written } = await mappedNames({ sourceField, targetField, type });

      expect(result.status).toBe('success');
      expect(result.anonymization?.namesInTexts?.unread).toBeUndefined();
      expect(result.anonymization?.namesInTexts?.people).toBe(1);
      // What the record holds, the texts say, read before it was written.
      const { FirstName, LastName } = written.Contact[0];
      expect([FirstName, LastName]).not.toContain('Marie');
      expect([FirstName, LastName]).not.toContain('Dupont');
      expect(written.Account[0].Description).toBe(
        `Spoke to ${String(LastName)} ${String(FirstName)}, Rose waters the garden.`,
      );
      expect(written.Case[0].Subject).toBe(`${String(FirstName)} ${String(LastName)} called`);
    },
  );

  it('looks for the people both of whose names a constant writes', async () => {
    const { result, written } = await mappedNames(
      { sourceField: 'Test', targetField: 'FirstName', type: 'constant' },
      { sourceField: 'Person', targetField: 'lastname', type: 'constant' },
    );

    expect(result.status).toBe('success');
    expect(written.Case[0].Subject).toBe('Test Person called');
    expect(written.Account[0].Description).toBe('Spoke to Person Test, Rose waters the garden.');
  });

  it('takes for hidden the name a constant writes where the source does not show its own', async () => {
    const source = SOURCE();
    delete source.Contact[0].FirstName;
    const { deps } = orgs({ source });

    const result = await new SyncOrchestrator(deps).execute(
      config([
        objectConfig('Contact', {
          fieldMappings: [{ sourceField: 'Test', targetField: 'FirstName', type: 'constant' }],
        }),
      ]),
    );

    expect(result.anonymization?.namesInTexts?.unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_FIELD' },
    ]);
    expect(result.status).toBe('partial');
  });

  it('names in a comment the company of its case, whose account a constant writes', async () => {
    const source = SOURCE();
    source.Case[0].SystemModstamp = OLD;
    const { deps, written } = orgs({ source });
    const run = config(
      [
        objectConfig('Account'),
        objectConfig('Case', {
          fieldMappings: [
            { sourceField: fakeId('001', 7), targetField: 'AccountId', type: 'constant' },
          ],
        }),
        objectConfig('CaseComment'),
      ],
      { mode: 'delta' },
    );

    const result = await new SyncOrchestrator({ ...deps, ...deltaOf(run) }).execute(run);

    expect(result.anonymization?.namesInTexts?.unread).toBeUndefined();
    expect(written.CaseComment[0].CommentBody).toContain(`${ORANGE} pays`);
  });

  it('leaves out of a one-way run the texts that may say a name hidden from the user, a simulation too', async () => {
    const source = SOURCE();
    delete source.Contact[0].FirstName;
    const { deps, written } = orgs({ source });

    const simulated = await new SyncOrchestrator(deps).simulate(config());
    const result = await new SyncOrchestrator(deps).execute(config());

    expect(written.Account[0]).toMatchObject({ Name: ORANGE });
    expect(written.Account[0]).not.toHaveProperty('Description');
    expect(written.Case[0]).not.toHaveProperty('Subject');
    expect(written.CaseComment[0]).not.toHaveProperty('CommentBody');
    for (const { anonymization } of [simulated, result]) {
      expect(anonymization?.namesInTexts).toMatchObject({
        unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
        textsLeft: 3,
      });
    }
    const said = syncAnonymizationLines(result.anonymization!).join('\n');
    expect(said).toContain('Contact: the user this run reads with does not see a field');
    expect(said).toContain('give the user read access to these objects, to their fields');
    expect(result.status).toBe('partial');
  });

  it('says in a simulation what a run would read, and writes nothing', async () => {
    const { deps, written, did } = orgs();

    const simulation = await new SyncOrchestrator(deps).simulate(config());

    expect(written).toEqual({});
    expect(simulation.anonymization?.namesInTexts).toEqual({
      people: 1,
      companies: 1,
      wholeTables: true,
      requests: did.length,
    });
    expect(syncAnonymizationLines(simulation.anonymization!).join('\n')).toContain(
      '  texts it would read for the names read in the source: 1 people',
    );
  });

  it('reads no name in the mode standard', async () => {
    const { deps, written, did } = orgs({ mode: 'standard' });

    const result = await new SyncOrchestrator(deps).execute(config());

    expect(did.filter((each) => !each.startsWith('write '))).toEqual([]);
    expect(result.anonymization).toBeUndefined();
    expect(written.Case[0].Subject).toBe('Marie Dupont called');
  });
});

describe('SyncOrchestrator, the people its records point at and it does not copy', () => {
  const ATLAS = fakeId('001', 7);
  const ASTRID = fakeId('003', 7);
  const LEO = fakeId('00Q', 7);
  const OWNER = fakeId('005', 7);
  const CASE = fakeId('500', 7);
  const made = (first: string, last: string): string =>
    `${as('firstName', first)} ${as('lastName', last)}`;

  /** A case and an account that name a contact, a lead and an owner none of the objects chosen holds. */
  const pointing = (): Record<string, Row[]> => ({
    Account: [
      {
        Id: ATLAS,
        Name: 'Atlas Partners',
        Description: 'Compte suivi par Astrid Lindqvist, puis Léo Marchetti.',
        SystemModstamp: NEW,
        Ext_Id__c: 'X-7',
      },
    ],
    Case: [
      {
        Id: CASE,
        Subject: 'Colis de Astrid Lindqvist',
        AccountId: ATLAS,
        ContactId: ASTRID,
        Sponsor__c: LEO,
        OwnerId: OWNER,
        SystemModstamp: NEW,
        Ext_Id__c: 'X-7',
      },
    ],
    CaseComment: [
      {
        Id: fakeId('00a', 7),
        ParentId: CASE,
        CommentBody: 'LINDQVIST Astrid a rappelé Nadia Ferrand.',
        SystemModstamp: NEW,
        Ext_Id__c: 'X-7',
      },
    ],
    Contact: [{ Id: ASTRID, FirstName: 'Astrid', LastName: 'Lindqvist', AccountId: null }],
    Lead: [{ Id: LEO, FirstName: 'Léo', LastName: 'Marchetti' }],
    User: [{ Id: OWNER, FirstName: 'Nadia', LastName: 'Ferrand', UserType: 'Standard' }],
  });
  const CHOSEN = ['Account', 'Case', 'CaseComment'].map((name) => objectConfig(name));
  const over = (options: Parameters<typeof orgs>[0]) => {
    const run = orgs(options);
    const cases = targetWriteFieldsOf({
      name: 'Case',
      fields: [
        ...(TARGET.Case.fields ?? []),
        lookup('ContactId', 'Contact'),
        lookup('Sponsor__c', 'Lead'),
        { ...lookup('OwnerId', 'Group'), referenceTo: ['Group', 'User'] },
      ].map((field) =>
        field.name === 'Ext_Id__c' ? { ...field, externalId: true, idLookup: true } : field,
      ),
    });
    run.deps.describeTargetFields = vi.fn(async (name: string) =>
      name === 'Case' ? cases : TARGET[name],
    );
    return run;
  };

  it('writes in every text the name their own record would have been given, and no record of theirs', async () => {
    const { deps, written, did } = over({ source: pointing() });

    const result = await new SyncOrchestrator(deps).execute(config(CHOSEN));

    expect(Object.keys(written).sort()).toEqual(['Account', 'Case', 'CaseComment']);
    // The account goes in before the case that alone points at either of them.
    expect(written.Account[0].Description).toBe(
      `Compte suivi par ${made('Astrid', 'Lindqvist')}, puis ${made('Léo', 'Marchetti')}.`,
    );
    expect(written.Case[0].Subject).toBe(`Colis de ${made('Astrid', 'Lindqvist')}`);
    expect(written.CaseComment[0].CommentBody).toBe(
      `${as('lastName', 'Lindqvist')} ${as('firstName', 'Astrid')} a rappelé ` +
        `${made('Nadia', 'Ferrand')}.`,
    );
    expect(result.status).toBe('success');
    expect(result.anonymization?.namesInTexts).toMatchObject({
      people: 3,
      wholeTables: true,
      requests: did.filter((each) => !each.startsWith('write ')).length,
    });
  });

  it('reads them by their ids with the rows that changed, in a delta run, a comment on a case that did not among them', async () => {
    const source = pointing();
    source.Account[0].SystemModstamp = OLD;
    source.Case[0].SystemModstamp = OLD;
    const { deps, written, did } = over({ source });
    const run = config(CHOSEN, { mode: 'delta' });
    const { deltaStore, deltaReads } = deltaOf(run);

    await new SyncOrchestrator({ ...deps, deltaStore, deltaReads }).execute(run);

    expect(Object.keys(written)).toEqual(['CaseComment']);
    expect(written.CaseComment[0].CommentBody).not.toMatch(/lindqvist|astrid|nadia|ferrand/i);
    const people = did.filter((each) => /FROM (Contact|Lead|User)/.test(each));
    expect(people).toHaveLength(3);
    for (const each of people) expect(each).toMatch(/ WHERE Id IN \('\w+'\)$/);
  });

  it('leaves out the texts that may name someone the source did not give, and those alone, and says it once', async () => {
    const source = pointing();
    source.Contact = [];
    const { deps, written } = over({ source });
    // Another case, whose people are all known.
    source.Case.push({
      ...source.Case[0],
      Id: fakeId('500', 8),
      ContactId: null,
      Subject: 'Appel de Nadia Ferrand',
      Ext_Id__c: 'X-8',
    });
    source.Contact.push({ Id: fakeId('003', 8), FirstName: 'Ines', LastName: 'Costa' });

    const result = await new SyncOrchestrator(deps).execute(config(CHOSEN));

    expect(written.Case[0]).not.toHaveProperty('Subject');
    expect(written.Case[1].Subject).toBe(`Appel de ${made('Nadia', 'Ferrand')}`);
    expect(written.CaseComment[0]).not.toHaveProperty('CommentBody');
    expect(result.anonymization?.namesInTexts).toMatchObject({
      unread: [{ objectApiName: 'Contact', code: 'RECORD_NOT_VISIBLE' }],
      textsLeft: 2,
    });
    expect(result.status).toBe('partial');
  });

  it('writes the name their own record would have been given for a company it does not copy, a comment on its case too', async () => {
    const source = pointing();
    source.Case[0].Subject = 'Devis Atlas Partners, atlas en papier';
    source.CaseComment[0].CommentBody = 'ATLAS PARTNERS rappelle.';
    const { deps, written, did } = over({ source });

    const result = await new SyncOrchestrator(deps).execute(config(CHOSEN.slice(1)));

    const company = as('companyName', 'Atlas Partners');
    expect(written.Case[0].Subject).toBe(`Devis ${company}, atlas en papier`);
    expect(written.CaseComment[0].CommentBody).toBe(`${company} rappelle.`);
    expect(written).not.toHaveProperty('Account');
    expect(did.filter((each) => / FROM Account /.test(each))).toEqual([
      `SELECT Id, Name FROM Account WHERE Id IN ('${ATLAS}')`,
    ]);
    expect(result.status).toBe('success');
    expect(result.anonymization?.namesInTexts).toMatchObject({ companies: 1 });
  });

  it('leaves out the texts that may say a company the source did not give, one word among them', async () => {
    const source = pointing();
    source.Account = [];
    source.Case[0].Subject = 'Atlas';
    source.CaseComment[0].CommentBody = 'Rappel';
    const { deps, written } = over({ source });

    const result = await new SyncOrchestrator(deps).execute(config(CHOSEN.slice(1)));

    expect(written.Case[0]).not.toHaveProperty('Subject');
    expect(written.CaseComment[0]).not.toHaveProperty('CommentBody');
    expect(result.anonymization?.namesInTexts).toMatchObject({
      unread: [{ objectApiName: 'Account', code: 'RECORD_NOT_VISIBLE' }],
      textsLeft: 2,
    });
    expect(result.status).toBe('partial');
  });

  it('reads none of them in the mode standard', async () => {
    const { deps, written, did } = over({ source: pointing(), mode: 'standard' });

    await new SyncOrchestrator(deps).execute(config(CHOSEN));

    expect(did.filter((each) => !each.startsWith('write '))).toEqual([]);
    expect(written.Case[0].Subject).toBe('Colis de Astrid Lindqvist');
  });
});
