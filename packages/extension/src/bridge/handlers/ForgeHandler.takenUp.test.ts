import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeTargetAutomation,
} from '@sandforge/shared';
import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ForgeExecutor, type FieldInfo } from '../../modules/forge/ForgeExecutor.js';
import { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import { ForgePlanGenerator } from '../../modules/forge/ForgePlanGenerator.js';
import { ForgeRunJournal } from '../../modules/forge/ForgeRunJournal.js';
import { GraphDiscoveryService } from '../../modules/forge/GraphDiscoveryService.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { cursorPages } from '../../modules/forge/queryAllPages.js';
import { memoryJournalKey } from '../../modules/forge/journalKey.js';
import type { ClassifiedField } from '../../core/precheck/fieldClassification.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import type { ObjectClassification } from '../../core/precheck/readOrgClassification.js';
import {
  ProductionGuard,
  type RunConfirmation,
  type WriteConfirmation,
} from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { SampleSourceOrg } from '../../test/sampleSourceOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { windowJournalLocks, type WindowJournalLocks } from '../../test/windowJournalLocks.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/*
 * A run an earlier version started from the graph of one that anonymized
 * nothing, stopped once it had written its account, then retried or resumed:
 * the real handler, discovery, orchestrator, executor, detector and journal.
 * What the target is sent is read, and what the user is told before it.
 */

type Row = Record<string, unknown>;

const field = (name: string, type: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  type,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: type === 'reference',
  nillable: true,
  ...(name === 'Id' || type === 'reference' ? {} : { length: 255 }),
  ...more,
});

const FIELDS: Readonly<Record<string, FieldInfo[]>> = {
  Account: [field('Id', 'id'), field('Name', 'string'), field('SSN__c', 'string')],
  Contact: [
    field('Id', 'id'),
    field('FirstName', 'string'),
    field('LastName', 'string'),
    field('AccountId', 'reference', { referenceTo: ['Account'] }),
  ],
};
const PREFIX: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Region__c: 'a0R',
};

const ACCOUNT = '001S00000000001AAA';
const CONTACTS = [
  { Id: '003S00000000001AAA', FirstName: 'Ingrid', LastName: 'Lindqvist' },
  { Id: '003S00000000002AAA', FirstName: 'Tomas', LastName: 'Okonedo' },
];

/** What names someone in the source. */
const NAMES = /Ingrid|Lindqvist|Tomas|Okonedo/;

const QUIET: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact', 'Region__c'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 1,
  bypassGrants: [],
};

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: ACCOUNT,
  depth: 'direct',
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

/** A disk in memory under a real journal, keyed as the platform writes paths. */
function journalOn(files: Map<string, string>): ForgeRunJournal {
  const at = (filePath: string): string => path.normalize(filePath);
  const append = (filePath: string, text: string): void =>
    void files.set(at(filePath), (files.get(at(filePath)) ?? '') + text);
  return new ForgeRunJournal({
    storagePath: '/storage',
    appendFile: async (filePath, content) => append(filePath, content),
    readLines: (filePath) =>
      (async function* lines(): AsyncGenerator<string> {
        for (const line of (files.get(at(filePath)) ?? '').split('\n')) yield line;
      })(),
    mkdir: async () => {},
    rm: async (filePath) => void files.delete(at(filePath)),
    listFiles: async (dirPath) =>
      [...files.keys()]
        .filter((filePath) => path.dirname(filePath) === at(dirPath))
        .map((filePath) => path.basename(filePath)),
    openRunFile: (filePath) => ({
      size: () => Buffer.byteLength(files.get(at(filePath)) ?? ''),
      append: (text) => append(filePath, String(text)),
      read: (offset, length) =>
        Buffer.from(files.get(at(filePath)) ?? '').subarray(offset, offset + length),
      close: () => {},
      key: memoryJournalKey(),
    }),
  });
}

describe('a run of an earlier version that anonymized nothing it was asked to, taken up', () => {
  let handler: ForgeHandler;
  let deps: HandlerDeps;
  let store: ConfigStore;
  let files: Map<string, string>;
  let locks: WindowJournalLocks;
  /** The records the target was sent, by object, in the order they were. */
  let sent: Array<{ object: string; row: Row }>;
  /** What the target does of the contacts it is sent. */
  let contacts: 'taken' | 'refused' | 'aborted' | 'one, then aborted';
  let asked: RunConfirmation[];
  let answer: boolean;
  /** Whether the source org says how it classifies its fields. */
  let classifies: boolean;
  /** What it says of an object it classifies a field of, or refuses to say it of. */
  let saidOf: Map<string, ObjectClassification>;
  /** The fields each object has, in both orgs, and the source's records. */
  let fields: Readonly<Record<string, FieldInfo[]>>;
  let source: SampleSourceOrg;

  beforeEach(() => {
    sent = [];
    asked = [];
    answer = true;
    classifies = true;
    saidOf = new Map();
    contacts = 'taken';
    files = new Map();
    locks = windowJournalLocks();
    fields = FIELDS;
    source = new SampleSourceOrg();
    for (const [object, held] of Object.entries(FIELDS)) {
      source.columns.set(object, ['IsDeleted', ...held.map(({ name }) => name)]);
    }
    source.add('Account', {
      Id: ACCOUNT,
      IsDeleted: false,
      Name: 'Harborline Freight',
      SSN__c: '078-05-1120',
    });
    for (const contact of CONTACTS) {
      source.add('Contact', { ...contact, IsDeleted: false, AccountId: ACCOUNT });
    }
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let n = 0;
    const broker = { postToWebview: vi.fn() };
    deps = {
      log: vi.fn(),
      broker: { ...broker, replyToRequester: broker.postToWebview },
      stateSync: {},
      orgManager: {
        getOrg: (id: string) => ({ orgType: 'Sandbox', alias: id === 'tgt' ? 'TGT' : 'SRC' }),
      },
      orgRegistry: {},
      configStore: store,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            asked.push(question);
            return answer;
          },
        }),
      },
      nextId: () => String(++n),
    } as unknown as HandlerDeps;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: async () => ({ records: [], done: true, totalSize: 0 }),
      request: async () => ({
        DataStorageMB: { Max: 200, Remaining: 150 },
        DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      }),
    } as never);

    const detector = new PIIDetector();
    const discoveryService = new GraphDiscoveryService({
      describeObject: async (_org, object) => ({
        name: object,
        fields: (fields[object] ?? []).map((f) => ({
          name: f.name,
          type: f.type ?? 'string',
          referenceTo: [...(f.referenceTo ?? [])],
          relationshipName: f.isReference ? f.name.replace(/Id$/, '') : null,
          isMasterDetail: false,
          nillable: true,
          createable: f.createable,
          updateable: f.updateable,
        })),
        childRelationships:
          object === 'Account'
            ? [
                {
                  childSObject: 'Contact',
                  field: 'AccountId',
                  relationshipName: 'Contacts',
                  isCascadeDelete: false,
                },
              ]
            : [],
      }),
      queryCount: async (_org, soql) => (await source.query(soql)).totalSize,
      detectPII: (named) => personalFieldsByApiName(detector, named),
      readFieldClassification: async (_org, objects) => {
        if (!classifies) throw new Error('INVALID_SESSION_ID');
        const none = { fields: new Map<string, ClassifiedField>() };
        return {
          requests: 1,
          objects: new Map(objects.map((object) => [object, saidOf.get(object) ?? none])),
        };
      },
      describeGlobal: async () =>
        Object.entries(PREFIX).map(([name, keyPrefix]) => ({ name, keyPrefix })),
    });
    const executor = new ForgeExecutor({
      describeFields: async (_org, object) => fields[object] ?? [],
      queryRecords: async (org, soql) => {
        const rows: Row[] = [];
        if (org !== 'src') return rows;
        for await (const page of cursorPages(source, soql)) rows.push(...page);
        return rows;
      },
      countRecords: async (_org, soql) => (await source.query(soql)).totalSize,
      insertRecords: async (_org, object, rows) =>
        rows.map((row, at) => {
          const taken = contacts === 'taken' || (contacts === 'one, then aborted' && at === 0);
          if (object === 'Contact' && !taken) {
            if (contacts !== 'refused') executor.abort();
            return { id: '', success: false, errors: ['FIELD_INTEGRITY_EXCEPTION: refused'] };
          }
          sent.push({ object, row: { ...row } });
          const id = `${PREFIX[object]}T${String(sent.length).padStart(11, '0')}AAA`;
          return { id, success: true, errors: [] };
        }),
      updateRecords: async (_org, _object, rows) =>
        rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
      isObjectCreatable: async () => true,
    });
    handler = new ForgeHandler(deps);
    handler.setForgeOrchestrator(new ForgeOrchestrator({ discoveryService, executor }), {
      planGenerator: new ForgePlanGenerator(),
      targetAutomation: {
        readForGraph: async () => QUIET,
        read: async () => QUIET,
      } as unknown as TargetAutomationReader,
      runJournal: journalOn(files),
      journalLocks: locks.opened(),
    });
  });

  afterEach(() => locks.dispose());

  /** Send a message of the panel and read the answers it had. */
  async function ask(
    type: string,
    payload: unknown,
  ): Promise<Array<BaseMessage & { payload: unknown }>> {
    const post = vi.mocked(deps.broker.postToWebview);
    post.mockClear();
    await handler.handle(
      inboundRequest({ id: `wv-${type}`, type, timestamp: Date.now(), payload } as BaseMessage),
    );
    return post.mock.calls.map(([m]) => m as BaseMessage & { payload: unknown });
  }

  async function answered<T>(type: string, payload: unknown, of: string): Promise<T> {
    const answers = await ask(type, payload);
    const said = answers.find((m) => m.type === of);
    if (!said) throw new Error(`${type}: ${JSON.stringify(answers)}`);
    return said.payload as T;
  }

  const history = async (): Promise<ForgeExecutionResult[]> =>
    (
      await answered<{ history: ForgeExecutionResult[] }>(
        'forge:history:list',
        {},
        'forge:history:list:response',
      )
    ).history;

  /** The graph a run that anonymized nothing left: its personal fields named, none selected. */
  const nothingSelected = async (): Promise<ForgeGraph> =>
    (
      await answered<{ graph: ForgeGraph }>(
        'forge:discover',
        { config: { ...CONFIG, anonymizePII: false } },
        'forge:discover:response',
      )
    ).graph;

  /**
   * That graph run with Anonymize on, its contact not written, and kept as a
   * version before 1.96.0 kept it: nothing says who left the fields.
   */
  async function stoppedRun(contactsAre: 'refused' | 'aborted'): Promise<ForgeExecutionResult> {
    contacts = contactsAre;
    const graph = await nothingSelected();
    await ask('forge:execute', { graph, config: CONFIG });
    const forget = (text: string): string => text.replaceAll('"leftAsChosen":true,', '');
    for (const [file, text] of files) files.set(file, forget(text));
    const kept = JSON.stringify(await history());
    const old = JSON.parse(kept.replaceAll(/,?"leftAsChosen":true/g, '')) as ForgeExecutionResult[];
    store.set('forge:history', old, 'forge');
    expect(sent.map(({ object }) => object)).toEqual(['Account']);
    expect(asked).toEqual([]);
    contacts = 'taken';
    sent = [];
    return old[0]!;
  }

  const writeQuestion = (): WriteConfirmation | undefined =>
    asked.find((question): question is WriteConfirmation => question.stage === 'write');

  it('anonymizes what a resume has left to write, once it said what the account copied', async () => {
    const run = await stoppedRun('aborted');
    const { result } = await answered<{ result: ForgeExecutionResult }>(
      'forge:resume-run',
      { forgeId: run.forgeId },
      'forge:execute:response',
    );

    expect(sent.map(({ object }) => object)).toEqual(['Contact', 'Contact']);
    expect(JSON.stringify(sent)).not.toMatch(NAMES);
    const copied = { objects: [{ objectApiName: 'Account', fields: ['SSN__c'] }] };
    expect(writeQuestion()?.copiedAsReadBefore).toEqual(copied);
    expect(result.copiedAsReadBefore).toEqual(copied);
    expect((await history())[0]?.copiedAsReadBefore).toEqual(copied);
  });

  it('writes nothing when the user declines, and the run can still be taken up', async () => {
    const run = await stoppedRun('aborted');
    answer = false;
    const { code } = await answered<{ code: string }>(
      'forge:resume-run',
      { forgeId: run.forgeId },
      'forge:execute:error',
    );
    expect(code).toBe('WRITE_DECLINED');
    expect(sent).toEqual([]);

    answer = true;
    await answered('forge:resume-run', { forgeId: run.forgeId }, 'forge:execute:response');
    expect(sent.map(({ object }) => object)).toEqual(['Contact', 'Contact']);
    expect(JSON.stringify(sent)).not.toMatch(NAMES);
  });

  it('does it from the results page too, with the graph it shows, and asks once of a run resumed twice', async () => {
    const run = await stoppedRun('aborted');
    contacts = 'one, then aborted';
    await ask('forge:resume-run', { forgeId: run.forgeId, graph: run.graph, config: CONFIG });
    const copied = writeQuestion()?.copiedAsReadBefore;
    expect(copied).toBeDefined();
    const [second] = await history();
    expect(second).toMatchObject({ retryOf: run.forgeId, copiedAsReadBefore: copied });

    // Opened on the page, it holds the graph with the fields read again.
    contacts = 'taken';
    asked = [];
    const { result } = await answered<{ result: ForgeExecutionResult }>(
      'forge:resume-run',
      { forgeId: second!.forgeId, graph: second!.graph, config: CONFIG },
      'forge:execute:response',
    );
    expect(asked).toEqual([]);
    expect(result.copiedAsReadBefore).toEqual(copied);
    expect(sent.map(({ object }) => object)).toEqual(['Contact', 'Contact']);
    expect(JSON.stringify(sent)).not.toMatch(NAMES);
  });

  it('anonymizes what a retry writes, once it said what the account copied', async () => {
    const run = await stoppedRun('refused');
    const { result } = await answered<{ result: ForgeExecutionResult }>(
      'forge:execute',
      { graph: run.graph, config: CONFIG, retryOf: run.forgeId },
      'forge:execute:response',
    );

    expect(sent.map(({ object }) => object)).toEqual(['Contact', 'Contact']);
    expect(JSON.stringify(sent)).not.toMatch(NAMES);
    const copied = { objects: [{ objectApiName: 'Account', fields: ['SSN__c'] }] };
    expect(writeQuestion()?.copiedAsReadBefore).toEqual(copied);
    expect(result.copiedAsReadBefore).toEqual(copied);
    // Its own entry says who left what: a retry of it reads nothing again.
    expect(result.graph.leftAsChosen).toBe(true);
  });

  it('says before it writes, and in its results, that the source org did not say how it classifies its fields', async () => {
    const run = await stoppedRun('aborted');
    classifies = false;
    const { result } = await answered<{ result: ForgeExecutionResult }>(
      'forge:resume-run',
      { forgeId: run.forgeId },
      'forge:execute:response',
    );

    const notRead = ['Account', 'Contact'].map((objectApiName) => ({
      objectApiName,
      message: 'INVALID_SESSION_ID',
    }));
    expect(writeQuestion()?.classificationNotRead).toEqual(notRead);
    expect(result.graph.classification?.refused).toEqual(notRead);
    expect((await history())[0]?.graph.classification?.refused).toEqual(notRead);
  });

  it('asks a run that takes up no other before it writes what the org alone may classify as personal', async () => {
    // Review named the objects, and the run wrote such a field as the source
    // holds it with no more than that.
    const refused = [{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }];
    const graph: ForgeGraph = {
      ...(await nothingSelected()),
      classification: { requests: 0, refused },
    };
    answer = false;
    const { code } = await answered<{ code: string }>(
      'forge:execute',
      { graph, config: CONFIG },
      'forge:execute:error',
    );
    expect(code).toBe('WRITE_DECLINED');
    expect(writeQuestion()?.classificationNotRead).toEqual(refused);
    expect(sent).toEqual([]);

    answer = true;
    await answered('forge:execute', { graph, config: CONFIG }, 'forge:execute:response');
    expect(sent.map(({ object }) => object)).toEqual(['Account', 'Contact', 'Contact']);
  });

  it('goes on as it began with a run of this version, whose fields its person left', async () => {
    contacts = 'aborted';
    const graph = await nothingSelected();
    await ask('forge:execute', { graph, config: CONFIG });
    const [run] = await history();
    expect(run?.graph.leftAsChosen).toBe(true);
    contacts = 'taken';
    sent = [];

    const { result } = await answered<{ result: ForgeExecutionResult }>(
      'forge:resume-run',
      { forgeId: run!.forgeId },
      'forge:execute:response',
    );
    expect(asked).toEqual([]);
    expect(sent.map(({ row }) => row['LastName'])).toEqual(['Lindqvist', 'Okonedo']);
    expect(result.copiedAsReadBefore).toBeUndefined();
  });

  it('anonymizes a personal field its source got while it was stopped, once it said so', async () => {
    contacts = 'one, then aborted';
    await ask('forge:execute', { graph: await nothingSelected(), config: CONFIG });
    const [run] = await history();
    contacts = 'taken';
    sent = [];
    // Added to the contacts since, and filled in.
    fields = { ...FIELDS, Contact: [...FIELDS['Contact']!, field('Email', 'email')] };
    source.columns.set('Contact', [...source.columns.get('Contact')!, 'Email']);
    const held = source.rows.get('Contact') ?? [];
    source.rows.set(
      'Contact',
      held.map((row) => ({ ...row, Email: `${String(row['LastName'])}@example.com` })),
    );

    const { result } = await answered<{ result: ForgeExecutionResult }>(
      'forge:resume-run',
      { forgeId: run!.forgeId },
      'forge:execute:response',
    );

    expect(sent.map(({ row }) => row['LastName'])).toEqual(['Okonedo']);
    expect(sent[0]?.row['Email']).toBeDefined();
    expect(sent[0]?.row['Email']).not.toMatch(/Okonedo@example\.com/);
    const copied = { objects: [{ objectApiName: 'Contact', fields: ['Email'] }], unsure: true };
    expect(writeQuestion()?.copiedAsReadBefore).toEqual(copied);
    expect(result.copiedAsReadBefore).toEqual(copied);
  });

  it('takes a run up though a table of its source was emptied since, says nothing was set up otherwise, and names the rows gone', async () => {
    contacts = 'aborted';
    await ask('forge:execute', { graph: await nothingSelected(), config: CONFIG });
    const [run] = await history();
    contacts = 'taken';
    sent = [];
    const ids = (source.rows.get('Contact') ?? []).map((row) => String(row['Id']));
    source.rows.set('Contact', []);

    const { result } = await answered<{ result: ForgeExecutionResult }>(
      'forge:resume-run',
      { forgeId: run!.forgeId, graph: run!.graph, config: CONFIG },
      'forge:execute:response',
    );

    expect(sent).toEqual([]);
    expect(result.status).toBe('partial');
    expect(
      result.errors?.flatMap(({ objectApiName, goneFromSource }) =>
        goneFromSource ? [{ objectApiName, ...goneFromSource }] : [],
      ),
    ).toEqual([{ objectApiName: 'Contact', rows: ids.length, ids }]);
    // Kept with it, for a retry to look for them again.
    expect(result.rowsLeft).toEqual([{ objectApiName: 'Contact', sourceIds: ids }]);
  });

  describe('whose contacts each name a region, met only as they are read', () => {
    const REGION = 'a0RS00000000001AAA';
    const STEWARD = 'Zelda Quartz';
    beforeEach(() => {
      const region = field('Region__c', 'reference', { referenceTo: ['Region__c'] });
      fields = {
        ...FIELDS,
        Contact: [...FIELDS['Contact']!, { ...region, nillable: false }],
        Region__c: [field('Id', 'id'), field('Name', 'string'), field('Origin_Note__c', 'string')],
      };
      for (const [object, held] of Object.entries(fields)) {
        source.columns.set(object, ['IsDeleted', ...held.map(({ name }) => name)]);
      }
      source.add('Region__c', {
        Id: REGION,
        IsDeleted: false,
        Name: 'North',
        Origin_Note__c: STEWARD,
      });
      const contacts = source.rows.get('Contact') ?? [];
      source.rows.set(
        'Contact',
        contacts.map((row) => ({ ...row, Region__c: REGION })),
      );
    });
    const regionSent = (): Row | undefined =>
      sent.find(({ object }) => object === 'Region__c')?.row;
    const graphOfTheAccount = async (): Promise<ForgeGraph> => {
      const graph = await nothingSelected();
      expect(graph.nodes.map((node) => node.objectApiName)).not.toContain('Region__c');
      return graph;
    };

    it('anonymizes the field of it the org alone classifies as personal', async () => {
      saidOf.set('Region__c', {
        fields: new Map([
          [
            'origin_note__c',
            {
              name: 'Origin_Note__c',
              classification: { classification: 'PII', complianceGroups: ['GDPR'] },
            },
          ],
        ]),
      });
      const graph = await graphOfTheAccount();
      await answered('forge:execute', { graph, config: CONFIG }, 'forge:execute:response');
      expect(regionSent()).toMatchObject({ Name: 'North' });
      expect(JSON.stringify(sent)).not.toContain(STEWARD);
      expect(asked).toEqual([]);
    });

    it('asks before it writes when the org does not say it, names it in its results, and writes nothing once told no', async () => {
      saidOf.set('Region__c', { fields: new Map(), refused: 'INSUFFICIENT_ACCESS' });
      const notRead = [{ objectApiName: 'Region__c', message: 'INSUFFICIENT_ACCESS' }];
      const graph = await graphOfTheAccount();
      answer = false;
      const { code } = await answered<{ code: string }>(
        'forge:execute',
        { graph, config: CONFIG },
        'forge:execute:error',
      );
      expect(code).toBe('WRITE_DECLINED');
      expect(writeQuestion()?.classificationNotRead).toEqual(notRead);
      expect(sent).toEqual([]);

      answer = true;
      const { result } = await answered<{ result: ForgeExecutionResult }>(
        'forge:execute',
        { graph, config: CONFIG },
        'forge:execute:response',
      );
      expect(regionSent()).toMatchObject({ Origin_Note__c: STEWARD });
      expect(result.graph.classification?.refused).toEqual(notRead);
    });

    it('asks of it a run that anonymizes, and no other', async () => {
      saidOf.set('Region__c', { fields: new Map(), refused: 'INSUFFICIENT_ACCESS' });
      const graph = await graphOfTheAccount();
      await answered(
        'forge:execute',
        { graph, config: { ...CONFIG, anonymizePII: false } },
        'forge:execute:response',
      );
      expect(writeQuestion()?.classificationNotRead).toBeUndefined();
    });
  });
});
