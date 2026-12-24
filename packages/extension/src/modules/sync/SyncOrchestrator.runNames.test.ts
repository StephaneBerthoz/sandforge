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
  const answer = (soql: string): { records: Row[]; done: true } => {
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
    const ids = / WHERE Id IN \((.*)\)$/.exec(soql)?.[1];
    return {
      records: (source[object] ?? [])
        .filter((row) => ids === undefined || ids.includes(`'${String(row.Id)}'`))
        .map((row) => Object.fromEntries(columns.map((column) => [column, row[column] ?? null]))),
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
      requests: did.slice(0, first).length,
    });
    expect(syncAnonymizationLines(result.anonymization!).join('\n')).toContain(
      '  texts read for the names of the run: 1 people by first and last name, 1 company name(s)',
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
    return async () => {
      for (const object of Object.keys(written)) delete written[object];
      const result = await new SyncOrchestrator({
        ...deps,
        deltaStore: store.deltaStore(),
        // Past what every record carries, and the five minutes a run reads again.
        deltaReads: { ...deltaOf(run).deltaReads!, latestModstamp: async () => LATER },
      }).execute(run);
      return {
        wrote: Object.values(written).reduce((sum, rows) => sum + rows.length, 0),
        status: result.status,
        unread: result.anonymization?.namesInTexts?.unread,
        said: syncAnonymizationLines(result.anonymization!).join('\n'),
      };
    };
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
    // Its other fields go in, by the strategy; the record it adds goes in whole.
    expect(kept).toMatchObject({ Name: ORANGE });
    expect(kept).not.toHaveProperty('Description');
    expect(added.Description).toContain('DUPONT Marie');
    expect(result.status).toBe('partial');
    expect(result.anonymization?.namesInTexts?.textsLeft).toBe(1);
    expect(syncAnonymizationLines(result.anonymization!).join('\n')).toContain(
      '1 text(s) left as the target has them',
    );

    // Every name read, the same run settles the text as any field.
    const whole = orgs({ source, held });
    const settled = await new SyncOrchestrator(whole.deps).execute(both);
    expect(settled.status).toBe('success');
    expect(whole.written.Account[0].Description).toBe(anonymized);
    expect(settled.anonymization?.namesInTexts).not.toHaveProperty('textsLeft');
  });

  it('goes on without the names the source refuses, says so, and ends partial', async () => {
    const { deps, written } = orgs({ refuse: 'Contact' });

    const result = await new SyncOrchestrator(deps).execute(config());

    // Written before the contact was read; those after it know its name.
    expect(written.Account[0].Description).toContain('DUPONT Marie');
    expect(written.Case[0].Subject).toBe(`${MARIE.first} ${MARIE.last} called`);
    expect(result.anonymization?.namesInTexts?.unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_FIELD' },
    ]);
    expect(syncAnonymizationLines(result.anonymization!).join('\n')).toContain(
      'names not read: Contact (INVALID_FIELD)',
    );
    expect(result.status).toBe('partial');
  });

  it('asks the source for no field it does not show, and looks for no name it cannot read whole', async () => {
    const source = SOURCE();
    delete source.Contact[0].FirstName;
    const { deps, did } = orgs({ source });

    const result = await new SyncOrchestrator(deps).execute(config([objectConfig('Contact')]));

    expect(did.filter((each) => each.startsWith('SELECT'))).toEqual([]);
    expect(result.anonymization?.namesInTexts).toBeUndefined();
  });

  it('says in a simulation what a run would read, and writes nothing', async () => {
    const { deps, written, did } = orgs();

    const simulation = await new SyncOrchestrator(deps).simulate(config());

    expect(written).toEqual({});
    expect(simulation.anonymization?.namesInTexts).toEqual({
      people: 1,
      companies: 1,
      requests: did.length,
    });
    expect(syncAnonymizationLines(simulation.anonymization!).join('\n')).toContain(
      '  texts it would read for the names of the run: 1 people',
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
