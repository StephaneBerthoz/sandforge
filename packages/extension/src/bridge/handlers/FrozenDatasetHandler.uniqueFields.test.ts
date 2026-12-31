import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BaseMessage, FrozenProjectConfig } from '@sandforge/shared';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

type Row = Record<string, unknown>;

const WON = '006000000000001AAA';

/** More badges than there are made-up first names to draw from. */
const COUNT = 200;
const BADGES: Row[] = Array.from({ length: COUNT }, (_, n) => ({
  Id: `a00${String(n).padStart(12, '0')}AAA`,
  Deal__c: WON,
  Nickname__c: `Nick${n}`,
}));

/** An opportunity and its badges, whose nickname the org holds unique or not. */
function orgWhose(unique: boolean) {
  const rows: Record<string, Row[]> = {
    Opportunity: [{ Id: WON, Name: 'Deal', StageName: 'Won' }],
    Badge__c: BADGES,
  };
  const describes: Record<string, unknown> = {
    Opportunity: {
      name: 'Opportunity',
      fields: [
        { name: 'Id', type: 'id' },
        { name: 'Name', type: 'string', nillable: false },
        { name: 'StageName', type: 'picklist', nillable: false },
      ],
      childRelationships: [
        {
          childSObject: 'Badge__c',
          field: 'Deal__c',
          relationshipName: 'Badges__r',
          cascadeDelete: true,
        },
      ],
    },
    Badge__c: {
      name: 'Badge__c',
      fields: [
        { name: 'Id', type: 'id' },
        { name: 'Nickname__c', type: 'string', nillable: true, length: 40, unique },
        {
          name: 'Deal__c',
          type: 'reference',
          referenceTo: ['Opportunity'],
          relationshipName: 'Deal__r',
          nillable: true,
        },
      ],
      childRelationships: [],
    },
  };
  const answer = (records: Row[], totalSize = records.length) => ({
    records,
    done: true,
    totalSize,
  });
  return {
    describeGlobal: async () => ({
      sobjects: [
        { name: 'Opportunity', keyPrefix: '006' },
        { name: 'Badge__c', keyPrefix: 'a00' },
      ],
    }),
    describe: async (name: string) => describes[name],
    queryMore: async () => answer([]),
    query: async (soql: string) => {
      if (soql.includes('axisValue')) return answer([{ axisValue: 'Won' }]);
      const among = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(([, name, list]) => ({
        name,
        values: list.split(',').map((value) => value.trim().replace(/^'|'$/g, '')),
      }));
      const equal = [...soql.matchAll(/(\w+) = '([^']*)'/g)];
      const found = (rows[/FROM (\w+)/.exec(soql)?.[1] ?? ''] ?? [])
        .filter((row) => among.every(({ name, values }) => values.includes(String(row[name]))))
        .filter((row) => equal.every(([, name, value]) => String(row[name]) === value));
      return soql.startsWith('SELECT COUNT()') ? answer([], found.length) : answer(found);
    },
  };
}

const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** The nicknames of the dataset a selection then an extraction of the org write. */
async function nicknamesFrozenFrom(org: ReturnType<typeof orgWhose>): Promise<string[]> {
  vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
  vi.mocked(getJsforceConnection).mockResolvedValue(org as never);
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-unique-'));
  dirs.push(sasDir);
  fs.writeFileSync(
    path.join(sasDir, 'rules.json'),
    JSON.stringify({
      rulesVersion: '1.0.0',
      rules: {
        'Opportunity.Name': { generator: 'companyName' },
        'Badge__c.Nickname__c': { generator: 'firstName' },
      },
    }),
  );
  const config: FrozenProjectConfig = {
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
  };
  const store = new Map<string, unknown>([['frozen:config', config]]);
  const postToWebview = vi.fn();
  let id = 0;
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
  for (const type of ['frozen:select', 'frozen:extract']) {
    await handler.handle(
      inboundRequest({
        id: type,
        type,
        timestamp: Date.now(),
        payload: { sourceOrgId: 'org-1' },
      } as BaseMessage),
    );
  }
  const errors = postToWebview.mock.calls
    .map(([message]) => message as { type: string; payload: unknown })
    .filter(({ type }) => type.endsWith(':error'));
  expect(errors).toEqual([]);
  const written = fs
    .readdirSync(sasDir, { recursive: true, encoding: 'utf8' })
    .filter((name) => path.basename(name) === 'Badge__c.json');
  expect(written).toHaveLength(1);
  const { records } = JSON.parse(fs.readFileSync(path.join(sasDir, written[0]), 'utf8')) as {
    records: Array<{ fields: Record<string, unknown> }>;
  };
  return records.map(({ fields }) => String(fields.Nickname__c));
}

describe('FrozenDatasetHandler — a field the source describes unique', () => {
  it('extracts 200 records with a value each there, which a load has the target take', async () => {
    const nicknames = await nicknamesFrozenFrom(orgWhose(true));

    expect(nicknames).toHaveLength(COUNT);
    expect(new Set(nicknames.map((name) => name.toLowerCase())).size).toBe(COUNT);
    expect(nicknames.some((name) => /^nick\d/i.test(name))).toBe(false);
  });

  it('extracts a name for each where its values may repeat too, the same as in a unique field', async () => {
    const nicknames = await nicknamesFrozenFrom(orgWhose(false));

    expect(nicknames).toHaveLength(COUNT);
    expect(new Set(nicknames).size).toBe(COUNT);
    expect(nicknames).toEqual(await nicknamesFrozenFrom(orgWhose(true)));
  });
});
