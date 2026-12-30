import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  FrozenControlReport,
  FrozenManifestInfo,
  FrozenProjectConfig,
  FrozenStatusInfo,
} from '@sandforge/shared';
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

const CASE = '500000000000001AAA';
const RECEIVED = '02s000000000001AAA';
const SENT = '02s000000000002AAA';
/** A customer who wrote, and the desk that answered: real people read both. */
const CUSTOMER = 'jane.doe@customer.example';
const DESK = 'desk@acme.example';

type Row = Record<string, unknown>;

/**
 * An org with a case, an email received on it and the answer sent. It
 * describes an email's `ValidatedFromAddress` as an org does: a restricted
 * picklist of the addresses its users may send from, which holds the address
 * of whoever sent the email.
 */
function orgWithEmails() {
  const rows: Record<string, Row[]> = {
    Case: [{ Id: CASE, Subject: 'Broken', Origin: 'Email', Level__c: 'Asked by Jane Doe' }],
    EmailMessage: [
      {
        Id: RECEIVED,
        ParentId: CASE,
        FromAddress: CUSTOMER,
        ValidatedFromAddress: CUSTOMER,
        Status: '0',
      },
      { Id: SENT, ParentId: CASE, FromAddress: DESK, ValidatedFromAddress: DESK, Status: '3' },
    ],
  };
  const field = (name: string, type: string, more: Row = {}) => ({
    name,
    type,
    nillable: true,
    compoundFieldName: null,
    ...more,
  });
  const listed = (...values: string[]) => ({
    restrictedPicklist: true,
    picklistValues: values.map((value) => ({ value, label: value, active: true })),
  });
  const describes: Record<string, unknown> = {
    Case: {
      name: 'Case',
      fields: [
        field('Id', 'id', { nillable: false }),
        field('Subject', 'string'),
        field('Origin', 'picklist', listed('Email', 'Web')),
        field('Level__c', 'picklist', listed('High', 'Low')),
      ],
      childRelationships: [
        {
          childSObject: 'EmailMessage',
          field: 'ParentId',
          relationshipName: 'EmailMessages',
          cascadeDelete: true,
        },
      ],
    },
    EmailMessage: {
      name: 'EmailMessage',
      fields: [
        field('Id', 'id', { nillable: false }),
        field('ParentId', 'reference', { referenceTo: ['Case'], relationshipName: 'Parent' }),
        field('FromAddress', 'email'),
        field('ValidatedFromAddress', 'picklist', listed(DESK)),
        field('Status', 'picklist', { nillable: false, ...listed('0', '3') }),
      ],
      childRelationships: [],
    },
  };
  const described: string[] = [];
  const answer = (records: Row[], totalSize = records.length) => ({
    records,
    done: true,
    totalSize,
  });
  const conn = {
    describeGlobal: async () => ({
      sobjects: [
        { name: 'Case', keyPrefix: '500' },
        { name: 'EmailMessage', keyPrefix: '02s' },
      ],
    }),
    describe: async (name: string) => {
      described.push(name);
      return describes[name];
    },
    queryMore: async () => answer([]),
    query: async (soql: string) => {
      if (soql.includes('axisValue')) return answer([{ axisValue: 'Email' }]);
      const lists = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(([, name, list]) => ({
        name,
        values: list.split(',').map((value) => value.trim().replace(/^'|'$/g, '')),
      }));
      const found = (rows[/FROM (\w+)/.exec(soql)?.[1] ?? ''] ?? []).filter((row) =>
        lists.every((c) => c.values.includes(String(row[c.name]))),
      );
      return soql.startsWith('SELECT COUNT()') ? answer([], found.length) : answer(found);
    },
  };
  return { conn, described };
}

describe('the values a Frozen dataset keeps without a rule', () => {
  let sasDir: string;
  let config: FrozenProjectConfig;

  beforeEach(() => {
    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-kept-words-'));
    config = {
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
      sasDir,
    };
    // The one rule written by hand, for the one address the describe calls an email.
    withRules({ 'EmailMessage.FromAddress': { generator: 'email' } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  function withRules(rules: Record<string, Row>): void {
    fs.writeFileSync(
      path.join(sasDir, 'rules.json'),
      JSON.stringify({ rulesVersion: '1.0.0', rules }),
    );
  }

  /** One step on a handler of its own, as each command is a process of its own. */
  async function step(type: string, payload: Row = {}): Promise<(answer: string) => Row> {
    let id = 0;
    const store = new Map<string, unknown>([['frozen:config', config]]);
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
    await handler.handle(
      inboundRequest({ id: type, type, timestamp: Date.now(), payload } as BaseMessage),
    );
    const messages = postToWebview.mock.calls.map(
      ([message]) => message as { type: string; payload: Row },
    );
    expect(messages.filter((message) => message.type === `${type}:error`)).toEqual([]);
    return (answer) => messages.find((message) => message.type === answer)?.payload as Row;
  }

  /** Selects then extracts, and gives what the extraction answered and wrote. */
  async function frozen(between: () => void = () => {}) {
    const { conn, described } = orgWithEmails();
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    await step('frozen:select', { sourceOrgId: 'org-1' });
    between();
    described.length = 0;
    const answered = await step('frozen:extract', { sourceOrgId: 'org-1' });
    const dataset = path.join(sasDir, 'dataset');
    const rowsOf = (objectApiName: string) =>
      (
        JSON.parse(
          fs.readFileSync(path.join(dataset, 'data', `${objectApiName}.json`), 'utf8'),
        ) as { records: Array<{ fields: Row }> }
      ).records.map(({ fields }) => fields);
    return {
      described: [...described],
      manifest: answered('frozen:extract:response').manifest as FrozenManifestInfo,
      report: answered('frozen:control:result').report as FrozenControlReport,
      cases: rowsOf('Case'),
      emails: rowsOf('EmailMessage'),
      files: ['Case.json', 'EmailMessage.json']
        .map((name) => fs.readFileSync(path.join(dataset, 'data', name), 'utf8'))
        .join('\n'),
    };
  }

  it("hold no address an email was sent from, whatever its field's type says, and none its picklist does not list", async () => {
    const { manifest, report, cases, emails, files } = await frozen();

    expect(files).not.toMatch(/customer\.example|acme\.example|Jane/i);
    expect(emails.map((email) => email.ValidatedFromAddress)).toEqual(['', '']);
    expect(emails.map((email) => email.FromAddress)).toEqual([
      expect.stringMatching(/@example\.invalid$/),
      expect.stringMatching(/@example\.invalid$/),
    ]);
    expect(emails.map((email) => email.Status)).toEqual(['0', '3']);
    expect(cases).toEqual([expect.objectContaining({ Origin: 'Email', Level__c: '' })]);
    expect(report.passed).toBe(true);
    expect(manifest.coverage).toMatchObject({
      keptWithoutARule: ['Case.Origin', 'EmailMessage.Status'],
      valuesNotKept: [{ field: 'Case.Level__c', values: 1 }],
      // The rules file has none for it: the field is named, as its values are gone.
      clearedWithoutARule: expect.arrayContaining([
        { field: 'EmailMessage.ValidatedFromAddress', values: 2 },
      ]),
    });
  });

  it('give the copy of the sender the pseudonym of the sender under the rule of an address', async () => {
    withRules({
      'EmailMessage.FromAddress': { generator: 'email' },
      'EmailMessage.ValidatedFromAddress': { generator: 'email' },
    });

    const { emails } = await frozen();

    for (const email of emails) expect(email.ValidatedFromAddress).toBe(email.FromAddress);
    expect(new Set(emails.map((email) => email.FromAddress)).size).toBe(2);
  });

  it('are read again from the org when the graph a selection kept does not say which they are', async () => {
    // Kept by the version before, the describes name the picklists without
    // their values: read as they are, no value would be a word of the schema.
    const { described, cases, manifest } = await frozen(() => {
      const file = path.join(sasDir, 'discovery.json');
      const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        describes: Record<string, { fields: Row[] }>;
      };
      for (const { fields } of Object.values(kept.describes)) {
        for (const each of fields) delete each.picklistValues;
      }
      fs.writeFileSync(file, JSON.stringify(kept));
    });

    expect(described).toContain('Case');
    expect(cases[0].Origin).toBe('Email');
    expect(manifest.coverage?.keptWithoutARule).toContain('Case.Origin');
  });

  it('are named when a dataset an earlier version froze holds real addresses, until it is extracted again', async () => {
    await frozen();
    const status = async () =>
      ((await step('frozen:status'))('frozen:status:response').status as FrozenStatusInfo).manifest;
    expect((await status())?.contactPointsKept).toBeUndefined();

    // As the version before wrote it: the address read, its field named kept,
    // and nothing said of what was emptied.
    const manifestPath = path.join(sasDir, 'dataset', 'manifest.json');
    const written = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      coverage: { valuesNotKept?: unknown; keptWithoutARule?: string[] };
    };
    delete written.coverage.valuesNotKept;
    written.coverage.keptWithoutARule?.push('EmailMessage.ValidatedFromAddress');
    fs.writeFileSync(manifestPath, JSON.stringify(written));
    const emailsPath = path.join(sasDir, 'dataset', 'data', 'EmailMessage.json');
    fs.writeFileSync(
      emailsPath,
      fs
        .readFileSync(emailsPath, 'utf8')
        .replaceAll('"ValidatedFromAddress":""', `"ValidatedFromAddress":"${CUSTOMER}"`),
    );

    const older = await status();
    expect(older?.contactPointsKept).toEqual([
      { field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 2 },
    ]);
    expect(JSON.stringify(older)).not.toContain(CUSTOMER);

    // The way out it names.
    await step('frozen:extract', { sourceOrgId: 'org-1' });
    expect((await status())?.contactPointsKept).toBeUndefined();
    expect(fs.readFileSync(emailsPath, 'utf8')).not.toContain(CUSTOMER);
  });
});
