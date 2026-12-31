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

const CASE = '500000000000001AAA';
const ASTRID = '003000000000001AAA';
const GRACE = '005000000000001AAA';
const COMPANY = '001000000000001AAA';
const DESCRIPTION =
  'Parcel of Astrid Lindqvist, taken by Grace Okafor. Astrid calls back; the road to Lindqvist Bay is closed.';

/** A case about a contact of a company, handled by a user, whose texts say their names. */
function org(
  refuses: readonly string[] = [],
  subjectLength = 255,
  subject = 'Devis Quorvath Reliures - presse',
) {
  const rows: Record<string, Row[]> = {
    Case: [
      {
        Id: CASE,
        Origin: 'Phone',
        Subject: subject,
        Description: DESCRIPTION,
        ContactId: ASTRID,
        AccountId: COMPANY,
        OwnerId: GRACE,
      },
    ],
    Contact: [{ Id: ASTRID, FirstName: 'Astrid', LastName: 'Lindqvist' }],
    Account: [{ Id: COMPANY, Name: 'Quorvath Reliures' }],
    User: [{ Id: GRACE, FirstName: 'Grace', LastName: 'Okafor', UserType: 'Standard' }],
  };
  const named = (name: string, ...more: Row[]) => ({
    name,
    fields: [
      { name: 'Id', type: 'id' },
      { name: 'FirstName', type: 'string', nillable: true, length: 40 },
      { name: 'LastName', type: 'string', nillable: false, length: 80 },
      ...more,
    ],
    childRelationships: [],
  });
  const describes: Record<string, unknown> = {
    Case: {
      name: 'Case',
      fields: [
        { name: 'Id', type: 'id' },
        { name: 'Origin', type: 'picklist', nillable: true },
        { name: 'Subject', type: 'string', nillable: true, length: subjectLength },
        { name: 'Description', type: 'textarea', nillable: true, length: 32_000 },
        {
          name: 'AccountId',
          type: 'reference',
          referenceTo: ['Account'],
          relationshipName: 'Account',
          nillable: true,
        },
        {
          name: 'ContactId',
          type: 'reference',
          referenceTo: ['Contact'],
          relationshipName: 'Contact',
          nillable: true,
        },
        {
          name: 'OwnerId',
          type: 'reference',
          referenceTo: ['Group', 'User'],
          relationshipName: 'Owner',
          nillable: false,
        },
      ],
      childRelationships: [],
    },
    Account: {
      name: 'Account',
      fields: [
        { name: 'Id', type: 'id' },
        { name: 'Name', type: 'string', nillable: false, length: 255 },
      ],
      childRelationships: [],
    },
    Contact: named('Contact'),
    User: named('User', { name: 'UserType', type: 'picklist', nillable: true }),
  };
  const soqls: string[] = [];
  const answer = (records: Row[], totalSize = records.length) => ({
    records,
    done: true,
    totalSize,
  });
  const conn = {
    describeGlobal: async () => ({
      sobjects: [
        { name: 'Case', keyPrefix: '500' },
        { name: 'Account', keyPrefix: '001' },
        { name: 'Contact', keyPrefix: '003' },
        { name: 'User', keyPrefix: '005' },
      ],
    }),
    describe: async (name: string) => describes[name],
    queryMore: async () => answer([]),
    query: async (soql: string) => {
      soqls.push(soql);
      const from = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      if (refuses.includes(from)) {
        throw Object.assign(new Error('insufficient access rights on object id'), {
          errorCode: 'INSUFFICIENT_ACCESS',
        });
      }
      if (soql.includes('axisValue')) return answer([{ axisValue: 'Phone' }]);
      const among = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(([, name, list]) => ({
        name,
        values: list.split(',').map((value) => value.trim().replace(/^'|'$/g, '')),
      }));
      const equal = [...soql.matchAll(/(\w+) = '([^']*)'/g)];
      const found = (rows[from] ?? [])
        .filter((row) => among.every(({ name, values }) => values.includes(String(row[name]))))
        .filter((row) => equal.every(([, name, value]) => String(row[name]) === value));
      return soql.startsWith('SELECT COUNT()') ? answer([], found.length) : answer(found);
    },
  };
  return { conn, soqls };
}

const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** The case a selection then an extraction of the org freeze, its contacts left out, and what the manifest says. */
async function frozenFrom(
  { conn, soqls }: ReturnType<typeof org>,
  rules: Record<string, unknown> = { 'Case.Description': { generator: 'redact' } },
): Promise<{
  subject: string;
  description: string;
  files: string;
  coverage: Row;
  askedAtSelection: string[];
}> {
  vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
  vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-people-'));
  dirs.push(sasDir);
  fs.writeFileSync(
    path.join(sasDir, 'rules.json'),
    JSON.stringify({ rulesVersion: '1.0.0', rules }),
  );
  const config: FrozenProjectConfig = {
    rootObject: 'Case',
    axes: [
      {
        name: 'origin',
        label: 'Origin',
        filterField: 'Origin',
        valuesSoql: 'SELECT Origin axisValue FROM Case GROUP BY Origin',
      },
    ],
    edgeCases: [],
    excludedObjects: ['Contact', 'Account'],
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
  let askedAtSelection: string[] = [];
  for (const type of ['frozen:select', 'frozen:extract']) {
    await handler.handle(
      inboundRequest({
        id: type,
        type,
        timestamp: Date.now(),
        payload: { sourceOrgId: 'org-1' },
      } as BaseMessage),
    );
    if (type === 'frozen:select') askedAtSelection = [...soqls];
  }
  const posted = postToWebview.mock.calls.map(
    ([message]) => message as { type: string; payload: Row },
  );
  expect(posted.filter(({ type }) => type.endsWith(':error'))).toEqual([]);
  const answered = posted.find(({ type }) => type === 'frozen:extract:response');
  const { coverage } = answered?.payload.manifest as { coverage: Row };
  const written = fs
    .readdirSync(sasDir, { recursive: true, withFileTypes: true, encoding: 'utf8' })
    .filter((entry) => entry.isFile() && entry.name !== 'rules.json')
    .map((entry) => path.join(entry.parentPath, entry.name));
  const cases = written.filter((name) => path.basename(name) === 'Case.json');
  expect(cases).toHaveLength(1);
  const { records } = JSON.parse(fs.readFileSync(cases[0], 'utf8')) as {
    records: Array<{ fields: Row }>;
  };
  return {
    subject: String(records[0].fields.Subject),
    description: String(records[0].fields.Description),
    files: written.map((name) => fs.readFileSync(name, 'utf8')).join('\n'),
    coverage,
    askedAtSelection,
  };
}

describe('FrozenDatasetHandler — the people a text names, whom the dataset does not hold', () => {
  it('writes a made-up name for the contact left out and the user its record points at', async () => {
    const { description, files, coverage, askedAtSelection } = await frozenFrom(org());

    expect(description).not.toMatch(/Astrid|Okafor|Grace/);
    // On a record about her, her last name alone goes with her, a place's included.
    expect(description).toMatch(
      /^Parcel of (\p{L}+) ([\p{L}' -]+), taken by [\p{L}' -]+\. \1 calls back; the road to \2 Bay is closed\.$/u,
    );
    // Nothing of them in any other file, the working folder's included.
    expect(files).not.toMatch(/Astrid|Okafor|Lindqvist/);
    expect(coverage).not.toHaveProperty('peopleNotRead');
    // A selection measures, and reads no name.
    expect(askedAtSelection.join('\n')).not.toMatch(/FirstName/);
  });

  it('says how many people the source did not give the name of, a text left as it says them', async () => {
    const { description, coverage } = await frozenFrom(org(['Contact']));

    expect(description).toMatch(/^Parcel of Astrid Lindqvist, taken by /);
    expect(description).not.toMatch(/Okafor/);
    expect(coverage).toMatchObject({ peopleNotRead: [{ object: 'Contact', people: 1 }] });
  });

  it('writes a made-up name for the company left out its record points at', async () => {
    const redacted = { 'Case.Subject': { generator: 'redact' } };
    const { subject, files, coverage } = await frozenFrom(org(), redacted);

    expect(subject).toMatch(/^Devis .+ - presse$/);
    expect(files).not.toMatch(/Quorvath|Reliures/i);
    expect(coverage).not.toHaveProperty('peopleNotRead');

    // An org that does not give it: the dataset says so.
    const refused = await frozenFrom(org(['Account']), redacted);
    expect(refused.subject).toBe('Devis Quorvath Reliures - presse');
    expect(refused.coverage).toMatchObject({ peopleNotRead: [{ object: 'Account', people: 1 }] });
  });

  it('counts in the manifest the texts cut to the length of their field', async () => {
    const redacted = { 'Case.Subject': { generator: 'redact' } };
    const source = org([], 40, 'Call jo@corp.test, then ring back');
    const { subject, coverage } = await frozenFrom(source, redacted);

    expect(subject).toMatch(/^Call [^\s@]+@example\.invalid, then$/);
    expect(coverage).toMatchObject({ textsCut: [{ field: 'Case.Subject', values: 1 }] });
    expect((await frozenFrom(org(), redacted)).coverage).not.toHaveProperty('textsCut');
  });

  it('reads nobody for a dataset that keeps no text', async () => {
    const source = org();
    const { description } = await frozenFrom(source, {});

    expect(description).toBe('');
    expect(source.soqls.join('\n')).not.toMatch(/FirstName|Name FROM Account/);
  });
});
