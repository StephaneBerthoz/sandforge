import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Connection, DescribeSObjectResult } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { main } from './sandforge-clone';
import { forgeDryRunCount, readForgeDryRun } from './env/kinds/forge.js';

/*
 * The platform creates every Knowledge article as a draft. A clone of a
 * published one left a draft nobody reads in the target, and said success.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ARTICLE = 'Knowledge__kav';
const SOURCE_ARTICLE = 'ka0S00000000001AAA';
const TARGET_ARTICLE = 'ka0T00000000001AAA';

const DESCRIBE = {
  name: ARTICLE,
  keyPrefix: 'ka0',
  createable: true,
  recordTypeInfos: [],
  childRelationships: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false },
    { name: 'Title', type: 'string', createable: true, nillable: false },
    { name: 'UrlName', type: 'string', createable: true, nillable: false },
    { name: 'PublishStatus', type: 'picklist', createable: false, nillable: false },
  ].map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
} as unknown as DescribeSObjectResult;

/** A sandbox with Knowledge on holding `rows`, whose publication `refusal` refuses, running `flow`. */
function fakeOrg(rows: FakeRow[], { refusal, flow }: { refusal?: Error; flow?: boolean } = {}) {
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const requests: unknown[] = [];
  const conn = {
    sobject: () => ({
      describe: async () => DESCRIBE,
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          rows.push({ ...record, Id: TARGET_ARTICLE, PublishStatus: 'Draft' });
          return { id: TARGET_ARTICLE, success: true, errors: [] };
        }),
    }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({ sobjects: [{ name: ARTICLE, keyPrefix: 'ka0' }] }),
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (soql.includes(' FROM FlowDefinitionView ')) {
        return page(
          flow && soql.includes('RecordAfterSave')
            ? [
                {
                  ApiName: 'Tell_Readers',
                  Label: 'Tell Readers',
                  ActiveVersionId: '301000000000001AAA',
                  DurableId: '300000000000001AAA',
                  TriggerType: 'RecordAfterSave',
                  RecordTriggerType: 'Update',
                  TriggerObjectOrEvent: { QualifiedApiName: ARTICLE },
                  NamespacePrefix: null,
                },
              ]
            : [],
        );
      }
      if (/ FROM (DuplicateRule|UserSetupEntityAccess|RecordType) /.test(soql)) return page([]);
      if (soql.includes(" ProcessType = 'Workflow'")) return page([]);
      if (soql === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
        return page([{ PermissionsViewEncryptedData: true }]);
      }
      if (/^SELECT COUNT\(\) /.test(soql)) {
        return { totalSize: rows.length, done: true, records: [] };
      }
      if (/CreatedById = |CreatedDate/.test(soql)) return page([]);
      return page(selectRows({ [ARTICLE]: rows }, soql.replace(' ORDER BY Id', '')));
    },
    queryMore: async () => page([]),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async (request: { method?: string; url?: string } | string) => {
      if (typeof request !== 'object' || request.method !== 'PATCH') return {};
      requests.push(request);
      if (refusal) throw refusal;
      for (const row of rows)
        if (request.url?.endsWith(String(row.Id))) row.PublishStatus = 'Online';
      return undefined;
    },
    metadata: { read: async () => [] },
  };
  return { conn: conn as unknown as Connection, rows, requests };
}

describe('sandforge-clone, a Knowledge article', () => {
  let printed: string[];
  let stdout: string;
  let orgs: Record<'SRC' | 'TGT', ReturnType<typeof fakeOrg>>;

  /** Clone the article the source holds as `status`; the exit code the command stopped on, if any. */
  async function clone(
    status: string,
    target: Parameters<typeof fakeOrg>[1] = {},
    ...extra: string[]
  ): Promise<number | undefined> {
    orgs = {
      SRC: fakeOrg([
        { Id: SOURCE_ARTICLE, Title: 'Reset', UrlName: 'reset', PublishStatus: status },
      ]),
      TGT: fakeOrg([], target),
    };
    try {
      await main([
        'node',
        'sandforge-clone.ts',
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--record',
        SOURCE_ARTICLE,
        '--skip-preflight',
        ...extra,
      ]);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  /** The `result` of the document `--json` printed. */
  const result = (): Record<string, unknown> =>
    (JSON.parse(stdout) as { result: Record<string, unknown> }).result;

  beforeEach(() => {
    printed = [];
    stdout = '';
    const print = (line: unknown): void => {
      printed.push(String(line));
    };
    vi.spyOn(console, 'log').mockImplementation(print);
    vi.spyOn(console, 'error').mockImplementation(print);
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      printed.push(String(chunk));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as 'SRC' | 'TGT'].conn);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is published in the target when the source holds it published, and the run says so', async () => {
    expect(await clone('Online')).toBeUndefined();
    expect(orgs.TGT.requests).toEqual([
      {
        method: 'PATCH',
        url: `/knowledgeManagement/articleVersions/masterVersions/${TARGET_ARTICLE}`,
        body: '{"publishStatus":"Online"}',
        headers: { 'Content-Type': 'application/json' },
      },
    ]);
    expect(orgs.TGT.rows).toMatchObject([{ Title: 'Reset', PublishStatus: 'Online' }]);
    expect(orgs.SRC.requests).toEqual([]);
    expect(printed).toContain('status:  success');
    expect(printed).toContain('  Knowledge__kav  1 article published, as the source holds them');
  });

  it('stays a draft when the source holds it as one, and the run says so', async () => {
    expect(await clone('Draft', {}, '--json')).toBeUndefined();

    expect(orgs.TGT.requests).toEqual([]);
    expect(orgs.TGT.rows).toMatchObject([{ Title: 'Reset', PublishStatus: 'Draft' }]);
    expect(result()).toMatchObject({
      status: 'success',
      errors: [],
      articles: [{ objectApiName: ARTICLE, published: 0, asInSource: 1 }],
    });
  });

  it('is said on a dry run, which publishes nothing, and in the plan of an environment', async () => {
    expect(await clone('Online', {}, '--dry-run', '--json')).toBeUndefined();

    expect(orgs.TGT.requests).toEqual([]);
    expect(result()['articles']).toEqual([{ objectApiName: ARTICLE, published: 1, asInSource: 0 }]);
    expect(forgeDryRunCount(readForgeDryRun(stdout)).notes).toEqual([
      'Knowledge__kav: 1 article the source holds published, which the run would publish once ' +
        'everything is written, a request each: whoever the channels show them to in the target ' +
        'reads them',
    ]);
  });

  it('left a draft by a refusal is said so, and the run is not a success', async () => {
    const refusal = Object.assign(new Error('you cannot publish articles'), {
      errorCode: 'INSUFFICIENT_ACCESS',
    });
    expect(await clone('Online', { refusal }, '--json')).toBeUndefined();

    expect(result()).toMatchObject({
      status: 'partial',
      successCount: 1,
      errors: [{ objectApiName: ARTICLE, failedCount: 1, leftDraft: true }],
    });
    expect(printed.join('\n')).toMatch(/Knowledge__kav: 1 still in Draft in TGT\. .*--resume /);
  });

  it('asks about a flow its publication starts before anything is written', async () => {
    expect(await clone('Online', { flow: true }, '--accept-emails')).toBe(1);

    expect(orgs.TGT.rows).toEqual([]);
    expect(printed.join('\n')).toContain(
      'a Knowledge article the source holds published, published once it went in as a draft',
    );
  });
});
