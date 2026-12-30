import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection, DescribeSObjectResult } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { main } from './sandforge-clone';

/*
 * A clone gives the relation of a contact the target held the role it lacks,
 * in an update the org refuses once someone wrote to the relation since it
 * was read: the call carries the date of that read.
 */

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const ACCOUNT_THERE = '001000000000801AAA';
const CONTACT_THERE = '003000000000801AAA';
const RELATION_THERE = '07k000000000801AAA';

const field = (name: string, more: Record<string, unknown> = {}) => ({
  name,
  type: 'string',
  createable: true,
  updateable: true,
  nillable: true,
  referenceTo: [],
  relationshipName: null,
  cascadeDelete: false,
  ...more,
});
const lookup = (name: string, object: string) =>
  field(name, { type: 'reference', referenceTo: [object] });

const describes: Record<string, DescribeSObjectResult> = Object.fromEntries(
  [
    {
      name: 'Account',
      keyPrefix: '001',
      fields: [field('Name')],
      childRelationships: [
        { childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' },
        {
          childSObject: 'AccountContactRelation',
          field: 'AccountId',
          relationshipName: 'AccountContactRelations',
        },
      ],
    },
    {
      name: 'Contact',
      keyPrefix: '003',
      fields: [field('LastName'), lookup('AccountId', 'Account')],
      childRelationships: [],
    },
    {
      name: 'AccountContactRelation',
      keyPrefix: '07k',
      fields: [
        lookup('AccountId', 'Account'),
        lookup('ContactId', 'Contact'),
        field('Roles'),
        field('IsDirect', { type: 'boolean', createable: false, updateable: false }),
      ],
      childRelationships: [],
    },
  ].map(({ fields, ...object }) => [
    object.name,
    {
      createable: true,
      recordTypeInfos: [],
      ...object,
      fields: [field('Id', { type: 'id', createable: false, updateable: false }), ...fields],
    } as unknown as DescribeSObjectResult,
  ]),
);

/** An account, its contact and the relation the platform keeps of the two. */
const held = (account: string, contact: string, relation: FakeRow): Record<string, FakeRow[]> => ({
  Account: [{ Id: account, Name: 'Example' }],
  Contact: [{ Id: contact, LastName: 'Martin', AccountId: account }],
  AccountContactRelation: [{ AccountId: account, ContactId: contact, IsDirect: true, ...relation }],
});

/** What the target was sent of its relations: each update, and the headers it carried. */
interface Sent {
  records: FakeRow[];
  headers: Record<string, string>;
}

/** An org holding `tables`: a record it holds under the same name is refused as its duplicate. */
function fakeOrg(orgId: string, tables: Record<string, FakeRow[]>) {
  const updates: Sent[] = [];
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    sobject: (name: string) => ({
      describe: async () => describes[name],
      create: async (records: FakeRow[]) =>
        records.map(() => ({
          success: false,
          errors: [
            {
              statusCode: 'DUPLICATE_VALUE',
              message: `duplicate value found: Name duplicates value on record with id: ${String(tables[name][0]['Id'])}`,
              fields: [],
            },
          ],
        })),
      update: async (records: FakeRow[], options?: { headers?: Record<string, string> }) => {
        if (name === 'AccountContactRelation') {
          updates.push({ records, headers: options?.headers ?? {} });
        }
        return records.map((record) => ({ id: record['Id'], success: true, errors: [] }));
      },
    }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({
      sobjects: Object.values(describes).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
    }),
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: orgId, IsSandbox: true }]);
      }
      if (!/ FROM (Account|Contact|AccountContactRelation)\b/.test(soql)) return page([]);
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { ...page([]), totalSize: (tables[counted[1]] ?? []).length };
      return page(selectRows(tables, soql));
    },
    queryMore: async () => page([]),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ({}),
    metadata: { read: async () => [] },
    soap: { getServerTimestamp: async () => ({ timestamp: '2026-12-01T10:00:00.000Z' }) },
  };
  return { conn: conn as unknown as Connection, updates };
}

describe('sandforge clone, a role given to the relation of a contact the target held', () => {
  let dir: string;
  let said: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-relations-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
    said = [];
    const say = (line: unknown): boolean => {
      said.push(String(line).trimEnd());
      return true;
    };
    vi.spyOn(console, 'log').mockImplementation(say);
    vi.spyOn(console, 'error').mockImplementation(say);
    vi.spyOn(process.stdout, 'write').mockImplementation(say);
    vi.spyOn(process.stderr, 'write').mockImplementation(say);
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${String(code)}): ${said.join('\n')}`);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('holds the update to when the relation was read', async () => {
    const target = fakeOrg(
      '00D000000000002AAA',
      held(ACCOUNT_THERE, CONTACT_THERE, {
        Id: RELATION_THERE,
        Roles: null,
        LastModifiedDate: '2026-11-05T09:00:07.000+0000',
        LastModifiedById: '005000000000002AAA',
      }),
    );
    const source = fakeOrg(
      '00D000000000001AAA',
      held(ACCOUNT, CONTACT, { Id: '07k000000000001AAA', Roles: 'Decision Maker' }),
    );
    const orgs = { SRC: source, TGT: target };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as 'SRC' | 'TGT'].conn);

    const line = `--record ${ACCOUNT} --depth direct --source SRC --target TGT --skip-preflight`;
    await main(['node', 'sandforge-clone.ts', ...line.split(' ')]);

    expect(target.updates).toEqual([
      {
        records: [{ Id: RELATION_THERE, Roles: 'Decision Maker' }],
        headers: expect.objectContaining({
          'If-Unmodified-Since': 'Thu, 05 Nov 2026 09:00:07 GMT',
        }) as Record<string, string>,
      },
    ]);
  });
});
