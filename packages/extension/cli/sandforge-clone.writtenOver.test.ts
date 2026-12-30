/**
 * `sandforge clone --upsert --anonymize-everything` onto contacts the target
 * already holds under real names: the made-up ones it writes over them make
 * no post in their feed, and what their field history and older posts still
 * say is counted and said at its end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { contactId, writtenOverOrgs, type WrittenOverOrgs } from '../src/test/writtenOverOrgs.js';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-clone.js';

type Row = Record<string, unknown>;

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: unknown) {
    super(`process.exit(${String(code)})`);
  }
}

/** One of the orgs, answering what a clone asks beside its rows, as a sandbox does. */
function asSandbox(org: Row, organizationId: string): Connection {
  const query = org.query as (soql: string) => Promise<unknown>;
  const describeOne = org.describe as (name: string) => Promise<Row>;
  const sobject = org.sobject as (name: string) => Row;
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const describe = async (name: string): Promise<Row> => {
    const described = await describeOne(name);
    return {
      ...{ keyPrefix: '003', createable: true, recordTypeInfos: [], childRelationships: [] },
      ...described,
      fields: (described.fields as Row[]).map((field) => ({
        ...{ nillable: true, referenceTo: [], relationshipName: null, cascadeDelete: false },
        ...field,
      })),
    };
  };
  return {
    ...org,
    describe,
    sobject: (name: string) => ({ ...sobject(name), describe: () => describe(name) }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({ sobjects: [{ name: 'Contact', keyPrefix: '003' }] }),
    metadata: { read: async () => [] },
    query: async (soql: string) => {
      if (soql.includes(' FROM Organization')) {
        return page([{ Id: organizationId, IsSandbox: true }]);
      }
      // The posts, the history and the contacts of the two orgs; nothing of the rest.
      return / FROM (Contact|ContactHistory|ContactFeed|FeedItem)\b/.test(soql)
        ? query(soql)
        : page([]);
    },
  } as unknown as Connection;
}

describe('sandforge clone --upsert, onto records its target holds under real names', () => {
  let stdout: string;
  let said: string;
  let orgs: WrittenOverOrgs;

  beforeEach(() => {
    orgs = writtenOverOrgs(1);
    const conns: Record<string, Connection> = {
      SRC: asSandbox(orgs.source, '00D000000000001AAA'),
      TGT: asSandbox(orgs.target, '00D000000000002AAA'),
    };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      ...{ alias, username: '', accessToken: 'token' },
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    }));
    vi.mocked(makeConn).mockImplementation((org) => conns[org.alias]);
    stdout = '';
    said = '';
    const heard = (line: unknown): void => void (said += `${String(line)}\n`);
    vi.spyOn(console, 'log').mockImplementation(heard);
    vi.spyOn(console, 'error').mockImplementation(heard);
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      said += String(chunk);
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new ExitCalled(code);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Clone the contact of the source onto the one the target holds under its key. */
  const clone = (...more: string[]): Promise<void> =>
    main([
      ...['node', 'sandforge-clone.ts', '--record', contactId(1)],
      ...['--source', 'SRC', '--target', 'TGT', '--skip-preflight', ...more],
    ]);

  it('makes no post of the real name it writes over, and says the line of history and the older post that hold it', async () => {
    const change = { FieldName: 'Contact.LastName', OldValue: 'Ada', NewValue: 'Quillhaven 1' };
    orgs.followed.post({ ParentId: contactId(1), changes: [change] });

    await clone('--upsert', '--anonymize-everything');

    expect(orgs.held.size).toBe(1);
    expect(orgs.held.get(contactId(1))?.LastName).not.toMatch(/Quillhaven|Doe/);
    expect(orgs.followed.posts).toHaveLength(1);
    expect(said).toContain('Contact: 1 line(s) of ContactHistory hold a value of a field');
    expect(said).toContain('Contact: 1 post(s) of ContactFeed hold a value of a field');
    expect(said).toMatch(
      /anonymize --org TGT --object Contact --anonymize-everything --purge-history\n/,
    );
    expect(said).not.toMatch(/Quillhaven|Ada/);
  });

  it('names them in --json', async () => {
    await clone('--upsert', '--anonymize-everything', '--json');
    expect(JSON.parse(stdout)).toMatchObject({
      historyLeft: [{ objectApiName: 'Contact', historyObject: 'ContactHistory', left: 1 }],
    });
  });

  it('goes as it did, and says nothing, when it writes the values of its source or nothing at all', async () => {
    await clone('--upsert', '--keep-contact-points', '--json');
    expect(orgs.held.get(contactId(1))?.LastName).toBe('Doe 1');
    expect(orgs.followed.soapCalls).toEqual([]);
    expect(orgs.followed.posts).toHaveLength(1);
    expect(JSON.parse(stdout)).not.toHaveProperty('historyLeft');

    stdout = '';
    await clone('--upsert', '--anonymize-everything', '--dry-run', '--json');
    expect(orgs.held.get(contactId(1))?.LastName).toBe('Doe 1');
    expect(JSON.parse(stdout)).not.toHaveProperty('historyLeft');
  });
});
