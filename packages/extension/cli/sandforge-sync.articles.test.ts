/**
 * `sandforge sync --object Knowledge__kav` between two orgs that read article
 * versions by their ids or one status alone: refused before its first write
 * with the filter to give, then run with that filter, through the real
 * orchestrator.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias, username: `${alias}@example.invalid` })),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: ['Knowledge__kav'],
      objects: [{ objectApiName: 'Knowledge__kav', flows: [], triggers: [] }],
      bypassGrants: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import { VERSION_FILTER_REFUSAL } from '../src/test/memoryKnowledgeOrg.js';
import { orgError } from '../src/test/memoryRemovalOrg.js';
import { saidThrown } from './saidLine.js';
import { makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});
const DESCRIBED = {
  name: 'Knowledge__kav',
  createable: true,
  updateable: true,
  recordTypeInfos: [],
  fields: [
    field('Id', 'id', { createable: false, updateable: false }),
    field('Title', 'string'),
    field('Ext__c', 'string', { externalId: true, unique: true }),
    field('PublishStatus', 'picklist', { createable: false, updateable: false }),
  ],
};

/** What each org was asked, and the versions the target was sent. */
let asked: { source: string[]; target: string[] };
let written: Array<Record<string, unknown>>;
let dir: string;
let said: string;

/** An org that holds `versions`, each read by its id or by one status alone. */
function org(side: 'source' | 'target', versions: Array<Record<string, unknown>>): Connection {
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const saved = (records: Array<Record<string, unknown>>) => {
    written.push(...records);
    return records.map((_, at) => ({ id: `ka000000000010${at}AAA`, success: true, errors: [] }));
  };
  const sobject = {
    describe: async () => DESCRIBED,
    create: async (records: Array<Record<string, unknown>>) => saved(records),
    upsert: async (records: Array<Record<string, unknown>>) => saved(records),
  };
  return {
    version: '66.0',
    query: async (soql: string) => {
      asked[side].push(soql);
      if (soql.includes('FROM Organization')) {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (!soql.includes('FROM Knowledge__kav')) return page([]);
      const status = /\bPublishStatus = '(\w+)'/.exec(soql)?.[1];
      if (status === undefined && !/\bId (?:=|IN)/.test(soql)) {
        throw orgError(VERSION_FILTER_REFUSAL.errorCode, VERSION_FILTER_REFUSAL.message);
      }
      return page(versions.filter((v) => status === undefined || v.PublishStatus === status));
    },
    queryMore: async () => page([]),
    sobject: () => sobject,
    describe: async () => DESCRIBED,
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      FileStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    }),
  } as unknown as Connection;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-articles-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  asked = { source: [], target: [] };
  written = [];
  said = '';
  const source = org('source', [
    { Id: 'ka0000000000001AAA', Title: 'Reset', Ext__c: 'K-1', PublishStatus: 'Online' },
    { Id: 'ka0000000000002AAA', Title: 'Begun', Ext__c: 'K-2', PublishStatus: 'Draft' },
  ]);
  const target = org('target', [
    { Id: 'ka0000000000009AAA', Title: 'Older', Ext__c: 'K-1', PublishStatus: 'Draft' },
  ]);
  vi.mocked(makeConn).mockImplementation((session) => (session.alias === 'SRC' ? source : target));
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation(((chunk: string) => {
      said += chunk;
      return true;
    }) as never);
  }
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});

afterEach(() => {
  process.exitCode = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const sync = (...args: string[]): Promise<void> =>
  main(['node', 'sandforge-sync.ts', '--source', 'SRC', '--target', 'TGT', ...args]);

/** A sync that is refused, and what it says of it, a line it ends on included. */
const refused = async (...args: string[]): Promise<string> => {
  await sync(...args).catch((err: unknown) => {
    said += `${saidThrown(err)}\n`;
  });
  return said;
};

describe('sandforge-sync --object Knowledge__kav, where a read names ids or one status', () => {
  it.each([
    ['a run', []],
    ['a dry run', ['--dry-run']],
  ])('%s is refused before its first write, with the filter to give', async (_name, flags) => {
    const said = await refused('--object', 'Knowledge__kav', ...flags);

    expect(said).toContain(`--where "Knowledge__kav=PublishStatus = 'Online'"`);
    expect(said).toContain('as drafts');
    expect(written).toEqual([]);
  });

  it('runs with that filter: the published versions, and none of another status', async () => {
    const line = await refused('--object', 'Knowledge__kav');
    const filter = /--where "([^"]+)"/.exec(line)?.[1] ?? '';

    await sync('--object', 'Knowledge__kav', '--where', filter);

    expect(written.map(({ Title }) => Title)).toEqual(['Reset']);
  });

  it('matches on a key the versions the target holds, whatever their status', async () => {
    await sync(
      ...['--object', 'Knowledge__kav:Ext__c'],
      ...['--where', "Knowledge__kav=PublishStatus = 'Online'", '--dry-run'],
    );

    expect(said).not.toContain('Implementation restriction');
    expect(asked.target.filter((soql) => soql.includes('Ext__c IN'))).toEqual(
      expect.arrayContaining([expect.stringContaining("PublishStatus = 'Draft' AND (Ext__c IN")]),
    );
  });
});
