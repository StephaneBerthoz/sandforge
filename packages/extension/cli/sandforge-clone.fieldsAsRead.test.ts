import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { main } from './sandforge-clone';

/*
 * The personal fields a clone copies as they are, by the file its line names:
 * one the source org classifies in Setup is read after the graph is
 * discovered, and the command anonymized it whatever the file said of it.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const CONTACT = '003000000000001AAA';

/** The contact's fields; the source org classifies the last two in Setup, whose names say nothing. */
const FIELDS = ['LastName', 'Email', 'Tier__c', 'Badge__c'];
const CLASSIFIED = ['Tier__c', 'Badge__c'];

/** A sandbox holding `rows` of contacts, running nothing, what it is sent to create kept. */
function fakeOrg(rows: FakeRow[]): { conn: Connection; created: Array<Record<string, unknown>> } {
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const created: Array<Record<string, unknown>> = [];
  const conn = {
    sobject: () => ({
      describe: async () => ({
        name: 'Contact',
        keyPrefix: '003',
        createable: true,
        recordTypeInfos: [],
        childRelationships: [],
        fields: ['Id', ...FIELDS].map((name) => ({
          name,
          type: name === 'Id' ? 'id' : name === 'Email' ? 'email' : 'string',
          createable: name !== 'Id',
          nillable: name !== 'Id',
          referenceTo: [],
          relationshipName: null,
        })),
      }),
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          created.push({ ...record });
          return { id: `00300000000090${created.length}AAA`, success: true, errors: [] };
        }),
    }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({ sobjects: [{ name: 'Contact', keyPrefix: '003' }] }),
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (
        / FROM (FlowDefinitionView|DuplicateRule|UserSetupEntityAccess|RecordType) /.test(soql) ||
        soql.includes(" ProcessType = 'Workflow'") ||
        / WHERE CreatedById = | WHERE Id IN .*CreatedDate|CreatedDate.* WHERE Id IN /.test(soql)
      ) {
        return page([]);
      }
      if (/^SELECT COUNT\(\) FROM /.test(soql)) return { ...page([]), totalSize: rows.length };
      return page(selectRows({ Contact: rows }, soql.replace(' ORDER BY Id', '')));
    },
    queryMore: async () => page([]),
    tooling: {
      query: async (soql: string) =>
        page(
          soql.includes('ComplianceGroup')
            ? FIELDS.map((name) => ({
                EntityDefinition: { QualifiedApiName: 'Contact' },
                QualifiedApiName: name,
                ComplianceGroup: CLASSIFIED.includes(name) ? 'GDPR' : null,
              }))
            : [],
        ),
      queryMore: async () => page([]),
    },
    request: async () => ({}),
    metadata: { read: async () => [] },
  };
  return { conn: conn as unknown as Connection, created };
}

describe('sandforge-clone, the personal fields its file copies as they are', () => {
  let folder: string;
  let stdout: string;
  let stderr: string;
  let orgs: Record<string, ReturnType<typeof fakeOrg>>;

  /** The path of a file holding `content`. */
  function fileOf(content: unknown): string {
    const path = join(folder, 'file.json');
    writeFileSync(path, JSON.stringify(content), 'utf8');
    return path;
  }

  /** Run the command to its end; what it prints under `--json`. */
  async function clone(...flags: string[]): Promise<Record<string, unknown>> {
    stdout = '';
    stderr = '';
    const words = ['--source', 'SRC', '--target', 'TGT', '--skip-preflight', '--json', ...flags];
    await main(['node', 'sandforge-clone.ts', ...words]);
    return JSON.parse(stdout) as Record<string, unknown>;
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-as-read-'));
    const row = {
      LastName: 'Quenneville',
      Email: 'o@acme.test',
      Tier__c: 'Gold',
      Badge__c: 'B-17',
    };
    orgs = { SRC: fakeOrg([{ Id: CONTACT, ...row }]), TGT: fakeOrg([]) };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias ?? '']!.conn);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      stderr += `${String(line)}\n`;
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  });

  it('copies as it is a field the source org classifies and --config leaves out, and anonymizes the others', async () => {
    const config = fileOf({ anonymization: { fieldsAsRead: { Contact: ['Badge__c'] } } });

    const ran = await clone('--record', CONTACT, '--config', config);

    expect(ran['anonymizedFields']).toEqual({ Contact: ['Email', 'LastName', 'Tier__c'] });
    expect(stderr).toContain('personal fields copied as they are: Contact.Badge__c');
    expect(orgs['TGT']!.created).toHaveLength(1);
    expect(orgs['TGT']!.created[0]).toMatchObject({ Badge__c: 'B-17' });
    expect(orgs['TGT']!.created[0]!['Tier__c']).not.toBe('Gold');

    // With no such file, the field is anonymized as the others are.
    const whole = await clone('--record', CONTACT, '--anonymize', '--dry-run');
    expect(whole['anonymizedFields']).toEqual({
      Contact: ['Badge__c', 'Email', 'LastName', 'Tier__c'],
    });
  });

  it('does as much with a template whose run left the field as it was, and not in a mode that sets its fields aside', async () => {
    const template = (more: Record<string, unknown>): string =>
      fileOf({
        id: 'tpl-1',
        name: 'Contacts',
        description: '',
        config: {
          inputMode: 'record',
          recordId: CONTACT,
          depth: 'direct',
          anonymizePII: true,
          skipEmpty: true,
          batchSize: 'auto',
        },
        anonymization: {
          rules: {},
          fields: [
            { objectApiName: 'Contact', fieldNames: ['LastName', 'Email', 'Tier__c'], ...more },
          ],
        },
        objectCount: 1,
        recordCount: 1,
        createdAt: '2026-10-01T08:00:00.000Z',
        lastUsedAt: '2026-10-01T08:00:00.000Z',
      });

    const asRead = template({ asRead: ['Badge__c'] });
    const ran = await clone('--template', asRead, '--dry-run');
    expect(ran['anonymizedFields']).toEqual({ Contact: ['Email', 'LastName', 'Tier__c'] });
    expect(stderr).toContain('personal fields copied as they are: Contact.Badge__c');

    // Its fields were chosen among fewer than the mode finds: all of them are set aside.
    const everything = await clone('--template', asRead, '--anonymize-everything', '--dry-run');
    expect(everything['anonymizedFields']).toEqual({
      Contact: ['Badge__c', 'Email', 'LastName', 'Tier__c'],
    });
    // One saved before templates kept them does not say it was left: it is anonymized.
    const before = await clone('--template', template({}), '--dry-run');
    expect(before['anonymizedFields']).toEqual({
      Contact: ['Badge__c', 'Email', 'LastName', 'Tier__c'],
    });
  });
});
