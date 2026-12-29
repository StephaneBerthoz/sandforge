import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  FrozenManifestInfo,
  FrozenProjectConfig,
  FrozenSelectionSummary,
  FrozenVerifyVerdict,
} from '@sandforge/shared';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { SasPathGuard } from '../../modules/frozendataset/SasPathGuard.js';
import { SasReferenceIdMappingStore } from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import { buildFrozenManifest, serializeManifest } from '../../modules/frozendataset/manifest.js';
import { writeCountingContract } from '../../modules/frozendataset/CountingContract.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

const WON = '006000000000001AAA';
const LIVE = '00T000000000001AAA';
const ARCHIVED = '00T000000000002AAA';
const ALSO_ARCHIVED = '00T000000000003AAA';
const DELETED = '00T000000000004AAA';

type Row = Record<string, unknown>;

/**
 * An org with an opportunity and its tasks, which answers a plain query
 * without the activities it archived nor its bin, as an org does, and
 * `queryAll` with both.
 */
function orgWith(tasks: Row[]) {
  const rows: Record<string, Row[]> = {
    Opportunity: [{ Id: WON, Name: 'Deal', StageName: 'Won' }],
    Task: tasks.map((task) => ({ WhatId: WON, Subject: 'Call', Status: 'Completed', ...task })),
  };
  const field = (name: string, type: string, more: Row = {}) => ({ name, type, ...more });
  const describes: Record<string, unknown> = {
    Opportunity: {
      name: 'Opportunity',
      fields: [
        field('Id', 'id'),
        field('Name', 'string', { nillable: false }),
        field('StageName', 'picklist', { nillable: false }),
      ],
      childRelationships: [
        { childSObject: 'Task', field: 'WhatId', relationshipName: 'Tasks', cascadeDelete: true },
      ],
    },
    Task: {
      name: 'Task',
      fields: [
        field('Id', 'id'),
        field('Subject', 'combobox', { nillable: true }),
        field('Status', 'picklist', { nillable: false }),
        field('WhatId', 'reference', {
          referenceTo: ['Opportunity'],
          relationshipName: 'What',
          nillable: true,
        }),
      ],
      childRelationships: [],
    },
  };
  const answer = (records: Row[], totalSize = records.length) => ({
    records,
    done: true,
    totalSize,
  });
  const conn = {
    describeGlobal: async () => ({
      sobjects: [
        { name: 'Opportunity', keyPrefix: '006' },
        { name: 'Task', keyPrefix: '00T' },
      ],
    }),
    describe: async (name: string) => describes[name],
    queryMore: async () => answer([]),
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      if (soql.includes('axisValue')) return answer([{ axisValue: 'Won' }]);
      const ids = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(([, name, list]) => ({
        name,
        values: list.split(',').map((value) => value.trim().replace(/^'|'$/g, '')),
      }));
      const equals = [...soql.matchAll(/(\w+) = (?:'([^']*)'|(true|false))/g)].map(
        ([, name, text, flag]) => ({ name, value: text ?? flag }),
      );
      const found = (rows[/FROM (\w+)/.exec(soql)?.[1] ?? ''] ?? [])
        .map((row) => ({ IsArchived: false, IsDeleted: false, ...row }) as Row)
        .filter((row) => options?.scanAll || (row.IsArchived !== true && row.IsDeleted !== true))
        .filter((row) => ids.every((c) => c.values.includes(String(row[c.name]))))
        .filter((row) => equals.every((c) => String(row[c.name]) === c.value));
      return soql.startsWith('SELECT COUNT()') ? answer([], found.length) : answer(found);
    },
  };
  return conn;
}

const SOURCE_TASKS: Row[] = [
  { Id: LIVE },
  { Id: ARCHIVED, IsArchived: true },
  { Id: ALSO_ARCHIVED, IsArchived: true },
  { Id: DELETED, IsArchived: true, IsDeleted: true },
];

const dirs: string[] = [];

/** A folder of its own, outside any repository. */
function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-archived-'));
  dirs.push(dir);
  return dir;
}

function configOf(extra: Partial<FrozenProjectConfig> = {}): FrozenProjectConfig {
  const sasDir = folder();
  fs.writeFileSync(
    path.join(sasDir, 'rules.json'),
    JSON.stringify({
      rulesVersion: '1.0.0',
      rules: { 'Opportunity.Name': { generator: 'companyName' } },
    }),
  );
  return {
    rootObject: 'Opportunity',
    axes: [
      {
        name: 'stage',
        label: 'Stage',
        filterField: 'StageName',
        valuesSoql: 'SELECT StageName axisValue FROM Opportunity GROUP BY StageName',
      },
    ],
    edgeCases: [],
    sasDir,
    ...extra,
  };
}

/** A handler over `config` and `kept`, and what it posted. */
function handlerOver(config: FrozenProjectConfig, kept: Record<string, unknown> = {}) {
  let id = 0;
  const store = new Map<string, unknown>([['frozen:config', config], ...Object.entries(kept)]);
  const postToWebview = vi.fn();
  const handler = new FrozenDatasetHandler({
    log: vi.fn(),
    broker: { postToWebview },
    stateSync: {},
    orgManager: { getOrg: vi.fn() },
    orgRegistry: {},
    configStore: {
      get: (key: string) => store.get(key),
      set: (key: string, value: unknown) => store.set(key, value),
    },
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    infraServices: { piiDetector: new PIIDetector() },
    nextId: () => String(++id),
  } as unknown as HandlerDeps);
  /** Sends a request and gives its answer of `type`, any error it posted failing the test. */
  const send = async <T>(type: string, payload: Row, answer: string): Promise<T> => {
    await handler.handle(
      inboundRequest({ id: type, type, timestamp: Date.now(), payload } as BaseMessage),
    );
    const messages = postToWebview.mock.calls.map(
      ([message]) => message as { type: string; payload: Row },
    );
    expect(messages.filter((message) => message.type === `${type}:error`)).toEqual([]);
    return messages.find((message) => message.type === answer)?.payload as T;
  };
  return { send };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('the tasks the source archived, in a Frozen dataset', () => {
  /** Selects then extracts, and gives what each measured. */
  async function frozen(archivedActivities?: boolean) {
    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
    vi.mocked(getJsforceConnection).mockResolvedValue(orgWith(SOURCE_TASKS) as never);
    const { send } = handlerOver(
      configOf(archivedActivities === undefined ? {} : { archivedActivities }),
    );
    const { selection } = await send<{ selection: FrozenSelectionSummary }>(
      'frozen:select',
      { sourceOrgId: 'org-1' },
      'frozen:select:response',
    );
    const { manifest } = await send<{ manifest: FrozenManifestInfo }>(
      'frozen:extract',
      { sourceOrgId: 'org-1' },
      'frozen:extract:response',
    );
    return { selected: selection.volumetry.measured.Task, manifest };
  }

  it('are left out of the volume and of the dataset, and counted in its manifest', async () => {
    const { selected, manifest } = await frozen();

    expect(selected).toBe(1);
    expect(manifest.volumetry.measured.Task).toBe(1);
    expect(manifest.coverage?.archivedActivities).toEqual([
      { objectApiName: 'Task', count: 2, taken: false },
    ]);
  });

  it('are measured and frozen with the others when the configuration takes them', async () => {
    const { selected, manifest } = await frozen(true);

    expect(selected).toBe(3);
    expect(manifest.volumetry.measured.Task).toBe(3);
    expect(manifest.coverage?.archivedActivities).toEqual([
      { objectApiName: 'Task', count: 2, taken: true },
    ]);
  });

  it('put in the graph an object every record of which is archived', async () => {
    // Counted empty, it was left out of the graph, and no extraction read it.
    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
    vi.mocked(getJsforceConnection).mockResolvedValue(
      orgWith([{ Id: ARCHIVED, IsArchived: true }]) as never,
    );
    const { send } = handlerOver(configOf({ archivedActivities: true }));

    const { selection } = await send<{ selection: FrozenSelectionSummary }>(
      'frozen:select',
      { sourceOrgId: 'org-1' },
      'frozen:select:response',
    );

    expect(selection.volumetry.measured.Task).toBe(1);
  });
});

describe('the tasks a load wrote, once the target archived them', () => {
  it('are there for its verification', async () => {
    // Salesforce archives an old closed task within the hour it was written:
    // a plain query no longer answers it, and the load read as having lost it.
    const loadStartedAt = '2026-09-24T10:00:00.000Z';
    const sasDir = folder();
    await new SasReferenceIdMappingStore(sasDir, { orgId: 'org-2' }).persist(
      new Map([
        ['Task-kept', LIVE],
        ['Task-archived', ARCHIVED],
      ]),
      {
        created: [{ objectApiName: 'Task', referenceIds: ['Task-kept', 'Task-archived'] }],
        startedAt: new Date(loadStartedAt),
      },
    );
    const contractPath = writeCountingContract(new SasPathGuard(), sasDir, {
      version: 1,
      orgId: 'org-2',
      datasetVersion: '1.0.0',
      writtenAt: '2026-09-24T10:05:00.000Z',
      loadStartedAt,
      objects: { Task: { fromFiles: 2, exclusionReasons: {}, excluded: 0, added: 0, expected: 2 } },
    });
    const datasetDir = path.join(sasDir, 'dataset');
    fs.mkdirSync(datasetDir);
    const manifestPath = path.join(datasetDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      serializeManifest(
        buildFrozenManifest({
          version: '1.0.0',
          source: { orgId: '00D000000000001AAA', decisionDate: '2026-09-01' },
          saltFingerprint: '0123456789ab',
          rulesVersion: '1.0.0',
          volumetry: { budgetMax: 2500, measured: { Task: 2 }, measuredAt: loadStartedAt },
          nonReidentification: {
            passed: true,
            checks: [],
            author: 'qa',
            checkedAt: loadStartedAt,
          },
          author: 'qa',
        }),
      ),
    );
    const { send } = handlerOver(configOf({ sasDir }), {
      'frozen:lastRun': {
        contractPath,
        datasetDir,
        manifestPath,
        targetOrgId: 'org-2',
        status: 'completed',
        at: '2026-09-24T10:05:01.000Z',
      },
    });
    const verdictWith = async (second: Row) => {
      vi.mocked(getJsforceConnection).mockResolvedValue(
        orgWith([{ Id: LIVE }, { Id: ARCHIVED, ...second }]) as never,
      );
      const { verdict } = await send<{ verdict: FrozenVerifyVerdict }>(
        'frozen:verify',
        { targetOrgId: 'org-2' },
        'frozen:verify:result',
      );
      return verdict.status;
    };

    expect(await verdictWith({ IsArchived: true })).toBe('passed');
  });
});
