import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import {
  forgetRefusedSessions,
  noteRefusedSession,
} from '../src/core/connection/refusedSession.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { sessionRenewedWords } from './sfFailure.js';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

/** What the org runs on the objects a test's run writes: nothing, unless the test says. */
const orgRuns = vi.hoisted(() => ({
  objects: [] as unknown[],
  bypassGrants: [] as unknown[],
  /** Whether the org stops taking the session as it is asked what it runs. */
  sessionEnds: false,
}));

/** What the org answers a call whose session it has ended. */
const SESSION_ENDED = 'INVALID_SESSION_ID: Session expired or invalid';

// What the org runs as a masking or a restore writes its records: nothing,
// as an org without flows or triggers on them answers, unless a test gives
// what it runs. The gate reads it before every write.
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      if (orgRuns.sessionEnds) {
        noteRefusedSession({ org: 'ORG', alias: 'ORG', renewal: sessionRenewedWords('ORG') });
      }
      return Promise.resolve({
        objectsRead: [...objects],
        objects: orgRuns.objects,
        ...(orgRuns.bypassGrants.length > 0 ? { bypassGrants: orgRuns.bypassGrants } : {}),
        unread: orgRuns.sessionEnds ? [{ part: 'flows', reason: SESSION_ENDED }] : [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
}));

// The org is reached through these three, and through nothing else: the
// session the sf CLI hands over, the query the extension types an org with,
// and the connection the handler opens.
vi.mock('./sfSession.js', () => ({ loadOrg: vi.fn() }));
vi.mock('../src/core/connection/AuthProvider.js', () => ({
  AuthProvider: class {
    validateConnection = validateConnection;
  },
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

const validateConnection = vi.hoisted(() => vi.fn());

import { SAVED_TEMPLATE_METHODS } from '@sandforge/shared';

import { loadOrg } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { ANONYMIZATION_TEMPLATES } from '../src/bridge/templates/anonymizationTemplates.js';
import { AnonymizationTemplateStore } from '../src/modules/dataops/AnonymizationTemplateStore.js';
import { BackupRecordStore } from '../src/modules/dataops/BackupRecordStore.js';
import { followInFeed } from '../src/test/followedOrg.js';
import { openMasking } from '../src/test/openMasking.js';
import { fileConfigStore } from './fileConfigStore.js';
import { commandOf, typedWord } from './invocation.js';
import {
  automaticPlanLines,
  dryRunLines,
  previewRefusals,
  main,
  maskingInterruptedLine,
  maskingQuestion,
  verificationNotMadeLine,
  missingFieldLine,
  notInSnapshotLines,
  notWritableLine,
  parseArgs,
  restoreInterruptedLine,
  resultLines,
  resumeDryRunLines,
  resumeOfferLines,
  sliceRefusals,
} from './sandforge-dataops';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A command line, as `process.argv` hands it over. */
function argv(...args: string[]): string[] {
  return ['node', 'sandforge-dataops.ts', ...args];
}

/** The fields of a contact the GDPR template masks, and one it leaves. */
/** The user the session of these orgs writes as. */
const RUN_USER = '005000000000001AAA';
const CONTACT_FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'Department',
  'CreatedDate',
];

/** `count` contacts, the first `scoped` of them under the last name the filter picks. */
function contactsOf(count: number, scoped: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    Id: `003${String(i + 1).padStart(12, '0')}`,
    FirstName: `First${i + 1}`,
    LastName: i < scoped ? `Scoped${i + 1}` : `Other${i + 1}`,
    Email: `person${i + 1}@example.com`,
    Phone: `+33 1 00 00 ${String(i + 1).padStart(2, '0')}`,
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    Department: 'Unmasked',
    // Long before any run.
    CreatedDate: '2026-01-05T09:00:00.000+0000',
  }));
}

/**
 * An org of contacts, read and written the way Salesforce does: a filter of
 * the shape `(Field LIKE 'prefix%')`, the rows past an Id, a LIMIT, the fields
 * a statement names, an update and an upsert on Id that change the rows.
 *
 * @param refuses - What the org answers a statement it refuses, as it words it.
 * @param readOnly - Fields the user may read and not edit.
 */
function orgOf(
  rows: Array<Record<string, unknown>>,
  refuses: (soql: string) => Error | undefined = () => undefined,
  readOnly: readonly string[] = [],
) {
  const kept = (soql: string): Array<Record<string, unknown>> => {
    const like = /\((\w+) LIKE '([^']*)%'\)/.exec(soql);
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const inList = /\bId IN \(([^)]*)\)/.exec(soql)?.[1];
    const ids = inList?.split(',').map((id) => id.trim().replace(/'/g, ''));
    const since = /\bCreatedDate >= (\S+)/.exec(soql)?.[1];
    return rows.filter(
      (r) =>
        (since === undefined || Date.parse(String(r.CreatedDate)) >= Date.parse(since)) &&
        (!like || String(r[like[1]]).startsWith(like[2])) &&
        (after === undefined || String(r.Id) > after) &&
        (ids === undefined || ids.includes(String(r.Id))),
    );
  };
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    const refused = refuses(soql);
    if (refused) throw refused;
    if (soql.includes('IsDeleted = true')) return { records: [], done: true, totalSize: 0 };
    if (soql.startsWith('SELECT COUNT() ')) {
      return { records: [], done: true, totalSize: kept(soql).length };
    }
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    const limit = Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? rows.length);
    const records = kept(soql)
      .slice(0, limit)
      .map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
    return { records, done: true, totalSize: records.length };
  });
  const write = (batch: Array<Record<string, unknown>>) =>
    batch.map((sent) => {
      Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
      return { success: true, id: sent.Id };
    });
  const update = vi.fn(async (batch: Array<Record<string, unknown>>) => write(batch));
  const upsert = vi.fn(async (batch: Array<Record<string, unknown>>) => write(batch));
  const describe = {
    name: 'Contact',
    label: 'Contact',
    createable: true,
    updateable: true,
    deletable: true,
    queryable: true,
    // Who created a contact is listed where a test gives it.
    fields: [
      ...CONTACT_FIELDS,
      ...(rows.some((r) => 'CreatedById' in r) ? ['CreatedById'] : []),
    ].map((name) => ({
      name,
      label: name,
      type: name === 'Id' ? 'id' : 'string',
      createable: name !== 'Id' && name !== 'CreatedDate' && !readOnly.includes(name),
      updateable: name !== 'Id' && name !== 'CreatedDate' && !readOnly.includes(name),
      permissionable: name !== 'Id' && name !== 'CreatedDate',
    })),
    recordTypeInfos: [],
    childRelationships: [],
  };
  vi.mocked(getJsforceConnection).mockResolvedValue({
    query,
    queryMore: vi.fn(),
    describe: vi.fn().mockResolvedValue(describe),
    sobject: vi.fn(() => ({ update, upsert })),
    soap: { undelete: vi.fn(async () => []) },
    // It classifies no field in Setup.
    tooling: { query: async (soql: string) => noFieldClassified(soql) },
    identity: async () => ({ user_id: RUN_USER }),
  } as never);
  return { update, upsert, query };
}

/**
 * An org with person accounts: a business account and a person account, a
 * contact and a lead, each object described with its own fields and read by
 * the fields and the conditions a statement names.
 *
 * @param hidden - Fields of Contact field-level security hides from the user,
 *   which hides them on the person accounts too.
 */
function personAccountOrg(hidden: readonly string[] = []) {
  const personFields = [
    'FirstName',
    'LastName',
    'PersonEmail',
    'PersonMailingStreet',
    'PersonMailingCity',
    'PersonMailingPostalCode',
    'PersonBirthdate',
  ].filter((f) => !hidden.some((h) => f === h || f === `Person${h}`));
  const rows: Record<string, Array<Record<string, unknown>>> = {
    Account: [
      { Id: '001000000000001AAA', IsPersonAccount: false, Name: 'Birchwood Dental' },
      {
        Id: '001000000000002AAA',
        IsPersonAccount: true,
        Name: 'Ottoline Quenneville',
        FirstName: 'Ottoline',
        LastName: 'Quenneville',
        PersonEmail: 'ottoline.q@example.com',
        PersonMailingStreet: '12 Harbour Row',
        PersonBirthdate: '1984-03-09',
      },
    ],
    Contact: contactsOf(1, 0),
    Lead: [{ Id: '00Q000000000001AAA', Email: 'lead@example.com', Phone: '+33 1 00 00 99' }],
  };
  const fieldsOf: Record<string, string[]> = {
    Account: ['Id', 'IsPersonAccount', 'Name', 'Phone', 'CreatedDate', ...personFields],
    Contact: [...CONTACT_FIELDS, 'Birthdate'].filter((f) => !hidden.includes(f)),
    Lead: ['Id', 'Email', 'Phone', 'CreatedDate'],
  };
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql.includes('IsDeleted = true')) return { records: [], done: true, totalSize: 0 };
    // Every record was created long before any run.
    if (soql.includes('CreatedDate >= ')) return { records: [], done: true, totalSize: 0 };
    const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
    const persons = soql.includes('(IsPersonAccount = true)');
    const kept = (rows[object] ?? []).filter((r) => !persons || r.IsPersonAccount === true);
    if (soql.startsWith('SELECT COUNT() ')) {
      return { records: [], done: true, totalSize: kept.length };
    }
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    // A field the describe leaves out is refused by name, as the org refuses it.
    const unknown = fields.find((f) => !(fieldsOf[object] ?? []).includes(f));
    if (unknown !== undefined) {
      throw new Error(`INVALID_FIELD: No such column '${unknown}' on entity '${object}'.`);
    }
    const records = kept.map((r) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null])));
    return { records, done: true, totalSize: records.length };
  });
  const update = vi.fn(
    async (_batch: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> => [],
  );
  vi.mocked(getJsforceConnection).mockResolvedValue({
    query,
    queryMore: vi.fn(),
    describe: vi.fn(async (object: string) => ({
      name: object,
      label: object,
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: (fieldsOf[object] ?? []).map((name) => ({
        name,
        label: name,
        type: name === 'Id' ? 'id' : name === 'IsPersonAccount' ? 'boolean' : 'string',
        nillable: true,
        createable: !['Id', 'IsPersonAccount', 'CreatedDate'].includes(name),
        updateable: !['Id', 'IsPersonAccount', 'CreatedDate'].includes(name),
        permissionable: !['Id', 'IsPersonAccount', 'CreatedDate'].includes(name),
      })),
      recordTypeInfos: [],
      childRelationships: [],
    })),
    sobject: vi.fn(() => ({ update, upsert: update })),
    soap: { undelete: vi.fn(async () => []) },
    // It classifies no field in Setup.
    tooling: { query: async (soql: string) => noFieldClassified(soql) },
  } as never);
  return { update, rows };
}

/** What the org says it is, as the extension's typing query reads it. */
function orgIs(edition: string, sandbox = false): void {
  validateConnection.mockResolvedValue({
    userId: '005000000000001AAA',
    username: 'user@example.com',
    displayName: 'User',
    orgId: '00D000000000001AAA',
    orgName: 'Example',
    orgType: edition,
    isSandbox: sandbox,
  });
}

describe('sandforge-dataops', () => {
  let stdout: string;
  let stderr: string;
  let store: string;

  beforeEach(() => {
    vi.clearAllMocks();
    orgRuns.objects = [];
    orgRuns.bypassGrants = [];
    orgRuns.sessionEnds = false;
    stdout = '';
    stderr = '';
    // A space in its name: the lines printed to type take it as one word.
    store = mkdtempSync(join(tmpdir(), 'sandforge dataops-test-'));
    process.exitCode = undefined;
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.mocked(loadOrg).mockResolvedValue({
      alias: 'ORG',
      username: 'user@example.com',
      instanceUrl: 'https://org.example.com',
      accessToken: 'token',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  /** Run a parse that is meant to be refused, and report the exit. */
  function refuse(...args: string[]): { code: number | undefined; message: string } {
    try {
      parseArgs(argv(...args));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return { code: err.code, message: stderr };
      throw err;
    }
    return { code: undefined, message: stderr };
  }

  /** Run the command, and the exit code it ended on. */
  async function run(...args: string[]): Promise<number | undefined> {
    try {
      await main(argv(...args, '--store', store));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  describe('parseArgs', () => {
    it('reads a run of one object, its template and its filter', () => {
      const args = parseArgs(
        argv(
          'anonymize',
          '--org',
          'ORG',
          '--object',
          'Contact',
          '--template',
          'tpl-gdpr-standard',
          '--where',
          "LastName LIKE 'Scoped%'",
          '--dry-run',
        ),
      );
      expect(args).toMatchObject({
        org: 'ORG',
        mode: 'dry-run',
        object: 'Contact',
        templateId: 'tpl-gdpr-standard',
        where: "LastName LIKE 'Scoped%'",
        yes: false,
      });
    });

    it('reads a run of every object its template masks when it names none', () => {
      const args = parseArgs(
        argv('anonymize', '--org', 'ORG', '--template', 'tpl-ccpa-california'),
      );
      expect(args).toMatchObject({ org: 'ORG', mode: 'run', templateId: 'tpl-ccpa-california' });
      expect(args.object).toBeUndefined();
    });

    it('reads a resume and a restore', () => {
      expect(
        parseArgs(
          argv('anonymize', '--org', 'O', '--object', 'Contact', '--template', 't', '--resume'),
        ).mode,
      ).toBe('resume');
      expect(parseArgs(argv('anonymize', '--org', 'O', '--restore', 'snap-1'))).toMatchObject({
        mode: 'restore',
        restoreId: 'snap-1',
      });
    });

    it('reads --resume --dry-run as the dry run of a resume, which writes nothing', () => {
      const line = ['anonymize', '--org', 'O', '--object', 'Contact', '--template', 't'];
      expect(parseArgs(argv(...line, '--resume', '--dry-run'))).toMatchObject({
        mode: 'dry-run',
        resume: true,
      });
      expect(parseArgs(argv(...line, '--dry-run'))).not.toHaveProperty('resume');
    });

    it('reads the file and the store of an environment on a dry run alone, a run saying neither', () => {
      const line = ['anonymize', '--org', 'O', '--object', 'Contact', '--template', 't'];
      const own = ['--environment', 'sandforge.yaml', '--run-store', '/kept'];
      expect(parseArgs(argv(...line, ...own, '--dry-run'))).toMatchObject({
        environment: 'sandforge.yaml',
        runStore: '/kept',
      });
      expect(refuse(...line, ...own)).toEqual({
        code: 2,
        message: expect.stringContaining(
          '--environment and --run-store: a dry run alone says it. Add --dry-run, or leave it out.',
        ),
      });
    });

    it('reads a rules file as the panel saves rules, named after the file when it names none', () => {
      const file = join(store, 'contact-rules.json');
      writeFileSync(file, JSON.stringify([{ fieldPattern: 'Contact.Email', ruleType: 'hash' }]));
      const args = parseArgs(
        argv('anonymize', '--org', 'O', '--object', 'Contact', '--rules', file),
      );
      expect(args.rules).toEqual({
        name: 'Rules from contact-rules.json',
        rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
      });
    });

    it('refuses a setting written beside a rule’s config, which the run would not read', () => {
      const file = join(store, 'beside.json');
      writeFileSync(
        file,
        JSON.stringify([{ fieldPattern: 'Contact.Phone', ruleType: 'mask', maskKeepLast: 4 }]),
      );
      let said = '';
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        said += String(chunk);
        return true;
      });
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit ${String(code)}`);
      }) as never);
      expect(() =>
        parseArgs(argv('anonymize', '--org', 'O', '--object', 'Contact', '--rules', file)),
      ).toThrow('exit 2');
      vi.mocked(process.stderr.write).mockRestore();
      vi.mocked(process.exit).mockRestore();
      expect(said).toContain(
        'rules.0.maskKeepLast: "maskKeepLast" is not a key of a masking rule, which takes ' +
          'fieldPattern, ruleType, config. Write it inside config.',
      );
    });

    it('masks every personal field with --anonymize-everything, or the variable when no template is named', () => {
      expect(parseArgs(argv('anonymize', '--org', 'O', '--anonymize-everything'))).toMatchObject({
        templateId: 'tpl-auto-personal',
      });
      expect(
        parseArgs(argv('anonymize', '--org', 'O'), { SANDFORGE_ANONYMIZATION: 'everything' }),
      ).toMatchObject({ templateId: 'tpl-auto-personal' });
      // A line that names its template masks with it: nothing changes silently.
      expect(
        parseArgs(argv('anonymize', '--org', 'O', '--template', 'tpl-gdpr-standard'), {
          SANDFORGE_ANONYMIZATION: 'everything',
        }),
      ).toMatchObject({ templateId: 'tpl-gdpr-standard' });
    });

    describe('a line that names its rules where the environment asks for everything', () => {
      const EVERYTHING = { SANDFORGE_ANONYMIZATION: ' Everything ' };
      const FIRST = 'SANDFORGE_ANONYMIZATION=everything is set, and';
      const said = (env: Record<string, string>, ...line: string[]): string => {
        const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
        try {
          parseArgs(argv('anonymize', '--org', 'O', ...line), env);
          return written.mock.calls.map(([chunk]) => String(chunk)).join('');
        } finally {
          written.mockRestore();
        }
      };

      it('says that it goes first, and that only the fields its rules name are masked', () => {
        expect(said(EVERYTHING, '--template', 'tpl-gdpr-standard')).toBe(
          `${FIRST} --template tpl-gdpr-standard on the line goes first: only the fields its ` +
            'rules name are masked. Give --anonymize-everything in its place to mask the ' +
            'personal fields SandForge recognizes.\n',
        );
        const file = join(store, 'mine.json');
        writeFileSync(file, JSON.stringify([{ fieldPattern: 'Contact.Email', ruleType: 'hash' }]));
        expect(said(EVERYTHING, '--rules', file)).toContain('mine.json on the line goes first');
      });

      it('does not tell a resume to change the rules it carries on with', () => {
        const line = said(EVERYTHING, '--template', 'tpl-gdpr-standard', '--resume');

        expect(line).toContain('only the fields its rules name are masked.');
        expect(line).not.toContain('--anonymize-everything');
      });

      it('says nothing of a line that masks everything, that masks nothing, or of a variable that asks for nothing', () => {
        expect(said(EVERYTHING)).toBe('');
        expect(said(EVERYTHING, '--anonymize-everything')).toBe('');
        expect(said(EVERYTHING, '--template', 'tpl-auto-personal')).toBe('');
        expect(said(EVERYTHING, '--template', 'tpl-gdpr-standard', '--abandon')).toBe('');
        const standard = { SANDFORGE_ANONYMIZATION: 'standard' };
        expect(said(standard, '--template', 'tpl-gdpr-standard')).toBe('');
      });
    });

    it('refuses --anonymize-everything with a template of its own, with exit 2', () => {
      const { code, message } = refuse(
        'anonymize',
        '--org',
        'O',
        '--template',
        'tpl-gdpr-standard',
        '--anonymize-everything',
      );
      expect(code).toBe(2);
      expect(message).toContain('tpl-auto-personal');
    });

    it.each([
      ['no command', ['--org', 'O', '--object', 'Contact', '--template', 't']],
      ['no org', ['anonymize', '--object', 'Contact', '--template', 't']],
      [
        'an org that is not an alias',
        ['anonymize', '--org', 'O&x', '--object', 'Contact', '--template', 't'],
      ],
      [
        'a filter with no object to hold it to',
        ['anonymize', '--org', 'O', '--template', 't', '--where', "LastName LIKE 'S%'"],
      ],
      [
        'two objects',
        ['anonymize', '--org', 'O', '--object', 'Contact', '--object', 'Lead', '--template', 't'],
      ],
      [
        'an object that is not an API name',
        ['anonymize', '--org', 'O', '--object', 'Contact; x', '--template', 't'],
      ],
      ['no rules', ['anonymize', '--org', 'O', '--object', 'Contact']],
      [
        'a template and a rules file',
        ['anonymize', '--org', 'O', '--object', 'Contact', '--template', 't', '--rules', 'r.json'],
      ],
      [
        'a filter that goes on past the condition',
        [
          'anonymize',
          '--org',
          'O',
          '--object',
          'Contact',
          '--template',
          't',
          '--where',
          'Id != null LIMIT 1',
        ],
      ],
      [
        'a flag where the filter should be',
        [
          'anonymize',
          '--org',
          'O',
          '--object',
          'Contact',
          '--template',
          't',
          '--where',
          '--dry-run',
        ],
      ],
      [
        'a restore of a run of its own',
        ['anonymize', '--org', 'O', '--restore', 's', '--object', 'Contact'],
      ],
      [
        'a cap that is not a number of records',
        [
          'anonymize',
          '--org',
          'O',
          '--object',
          'Contact',
          '--template',
          't',
          '--max-records',
          'all',
        ],
      ],
    ])('refuses %s with exit 2', (_label, args) => {
      const { code, message } = refuse(...args);
      expect(code).toBe(2);
      expect(message).not.toBe('');
    });

    it.each([
      ['below the fewest a snapshot holds', '50'],
      ['past the most a snapshot holds', '2000000'],
    ])('refuses a cap %s, which it read as the bound without a word: exit 2', (_label, cap) => {
      // Run on the trap org, --max-records 50 was taken, and its dry run said
      // "more than the 100 a snapshot holds of one object".
      const { code, message } = refuse(
        'anonymize',
        '--org',
        'O',
        '--object',
        'Lead',
        '--template',
        't',
        '--max-records',
        cap,
      );
      expect(code).toBe(2);
      expect(message).toBe(
        `--max-records takes 100 to 1000000 records, not ${cap}: a snapshot holds at least 100 ` +
          'records of one object and at most 1000000; past that, --slices masks the object in ' +
          'slices of --max-records records, each backed up just before it is masked, or narrow ' +
          'the run with --where.\n',
      );
    });

    it('reads the fewest and the most a snapshot holds as given', () => {
      for (const cap of [100, 1_000_000]) {
        expect(
          parseArgs(
            argv(
              'anonymize',
              '--org',
              'O',
              '--object',
              'Lead',
              '--template',
              't',
              '--max-records',
              String(cap),
            ),
          ),
        ).toMatchObject({ maxRecords: cap });
      }
    });

    it('refuses a rules file with a method the panel does not save', () => {
      const file = join(store, 'bad.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'Bad',
          rules: [{ fieldPattern: 'Contact.Email', ruleType: 'scramble' }],
        }),
      );
      const { code, message } = refuse(
        'anonymize',
        '--org',
        'O',
        '--object',
        'Contact',
        '--rules',
        file,
      );
      expect(code).toBe(2);
      expect(message).toContain('not rules the panel saves');
    });

    it('shows the command the script is really run with', () => {
      expect(refuse('--help').code).toBe(0);
      expect(stdout).toContain(
        'pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize',
      );
    });

    it('names its four commands from its first lines, and the flags that delete the history and verify', () => {
      expect(refuse('--help').code).toBe(0);
      const [head = '', rest = ''] = stdout.split('\nUsage:');
      const title = head.split('\n\nExamples')[0] ?? '';
      expect(title.replace(/\s+/g, ' ').trim()).toBe(
        "sandforge dataops — mask an org's records and put them back, verify a masking, list " +
          'templates and the copies this machine keeps, without the editor.',
      );
      const required = /\n {2}anonymize +(.+\n(?: {20,}.+\n)*)/.exec(rest)?.[1] ?? '';
      expect(required.replace(/\s+/g, ' ')).toMatch(
        /^the command; or verify, .*, or templates, .*, or copies, /,
      );
      expect(stdout).toContain('--purge-history');
      expect(stdout).toContain('--verify');
    });

    it('names in its help every template that ships and every method a rules file may give', () => {
      expect(refuse('--help').code).toBe(0);
      const help = stdout.replace(/\s+/g, ' ');
      for (const template of ANONYMIZATION_TEMPLATES) expect(help).toContain(template.id);
      for (const method of SAVED_TEMPLATE_METHODS) expect(help).toContain(method);
      expect(help).toContain('redact replaces the personal data a text holds');
    });

    it('refuses a rules file that carries a salt beside its rules, saying why, before any org', () => {
      const file = join(store, 'salted.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'Salted',
          salt: 'written-down',
          rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
        }),
      );

      const { code, message } = refuse('anonymize', '--org', 'O', '--rules', file, '--dry-run');

      expect(code).toBe(2);
      expect(message).toContain(
        'A template carries no salt: the run draws its key as it starts. Take salt out of the file',
      );
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('reads a rules file that redacts a description', () => {
      const file = join(store, 'redact.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'Descriptions',
          rules: [{ fieldPattern: 'Contact.Description', ruleType: 'redact' }],
        }),
      );

      const args = parseArgs(
        argv('anonymize', '--org', 'O', '--object', 'Contact', '--rules', file),
      );

      expect(args.rules).toEqual({
        name: 'Descriptions',
        rules: [{ fieldPattern: 'Contact.Description', ruleType: 'redact' }],
      });
    });
  });

  describe('against an org', () => {
    it('says in a dry run what a run would mask — fields, records, new values — and writes nothing', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(30, 20);
      const before = rows.map((r) => ({ ...r }));
      const { update } = orgOf(rows);

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--where',
        "LastName LIKE 'Scoped%'",
        '--dry-run',
      );

      expect(code).toBeUndefined();
      expect(update).not.toHaveBeenCalled();
      expect(rows).toEqual(before);
      expect(stdout).toContain('dry run — nothing is written');
      expect(stdout).toContain('  Contact: 20 record(s) to mask');
      expect(stdout).toContain(
        '    fields: FirstName (fake), LastName (fake), Email (fake), Phone (mask), ' +
          'MailingStreet (fake), MailingCity (fake), MailingPostalCode (mask)',
      );
      // New values only: the records' own stay off the terminal.
      expect(stdout).toContain('the first records, masked as a run masks them');
      expect(stdout).not.toContain('person1@example.com');
    });

    it('says in a dry run of --anonymize-everything the rules it drew from the org, in everything, and no value', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(30, 20);
      const before = rows.map((r) => ({ ...r }));
      const { update } = orgOf(rows);

      await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--anonymize-everything',
        '--dry-run',
        '--json',
      );

      expect(update).not.toHaveBeenCalled();
      expect(rows).toEqual(before);
      expect(stderr).toContain(
        'template: Recognized personal fields (automatic) (tpl-auto-personal)',
      );
      expect(stderr).toMatch(/anonymize everything: \d+ rule\(s\) drawn from the org on Contact/);
      expect(stderr).toContain('LastName (fake)');
      expect(stderr).not.toContain('personal fields no rule of the template masks');
      expect(JSON.parse(stdout)).toMatchObject({ anonymizationMode: 'everything' });
      expect(stdout + stderr).not.toContain('person1@example.com');
    });

    it('names in a dry run the personal fields its rules leave, with the rule a copy would add, and no value', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(30, 20);
      const before = rows.map((r) => ({ ...r }));
      const { update } = orgOf(rows);
      const file = join(store, 'emails.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'emails-only',
          rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
        }),
      );

      await run('anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file, '--dry-run');

      expect(update).not.toHaveBeenCalled();
      expect(rows).toEqual(before);
      expect(stdout).toContain(
        '  personal fields no rule of the template masks (the inventory read the last 200 ' +
          'records of each object,',
      );
      expect(stdout).toContain(
        '    Contact.FirstName: fake (30 of 30 records sampled hold a value)',
      );
      expect(stdout).toContain('    Contact.Phone: fake (30 of 30 records sampled hold a value)');
      expect(stdout).not.toContain('Contact.Email:');
      // Back to the rules file: the template the dry run holds is in no store to export.
      expect(stdout).toContain(
        `add these rules to ${typedWord(file)} and run with --rules ${typedWord(file)}`,
      );
      expect(stdout).not.toContain('templates --export');
      // Names and counts: the sample's values stay off the terminal.
      expect(stdout).not.toContain('person1@example.com');
      expect(stdout).not.toContain('rue Example');
    });

    it('ends a dry run on what a real run would mask, and the line that runs it, the dry run’s without --dry-run', async () => {
      const file = join(store, 'emails.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'emails-only',
          rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
        }),
      );

      await run('anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file, '--dry-run');

      const lines = stdout.trimEnd().split('\n');
      expect(lines.slice(-4)).toEqual([
        'Dry run: nothing was written to ORG.',
        expect.stringMatching(/^Would mask \d+ records? in 1 object \(Contact \d+\)\.$/),
        'A real run would go. To run it:',
        `  ${commandOf('dataops')} anonymize --org ORG --object Contact --rules ${typedWord(file)} ` +
          `--store ${typedWord(store)}`,
      ]);
    });

    it('writes a template to a file with templates --export, reaching no org, and --rules takes the file as it is', async () => {
      const file = join(store, 'gdpr.json');

      expect(await run('templates', '--export', 'tpl-gdpr-standard', '--out', file)).toBe(0);

      expect(loadOrg).not.toHaveBeenCalled();
      expect(stdout).toContain('exported "GDPR Standard"');
      const read = parseArgs(argv('anonymize', '--org', 'ORG', '--rules', file, '--dry-run'));
      expect(read.rules?.name).toBe('GDPR Standard');
      expect(read.rules?.rules).toHaveLength(14);
      expect(read.rules?.rules).toContainEqual({
        fieldPattern: 'Contact.Phone',
        ruleType: 'mask',
        config: { maskKeepLast: 4 },
      });
    });

    it('runs the template that ships with --rules on its own exported file, saving no copy under a name it holds', async () => {
      orgIs('Developer Edition');
      orgOf(contactsOf(5, 5));
      const file = join(store, 'gdpr.json');
      await run('templates', '--export', 'tpl-gdpr-standard', '--out', file);
      stdout = '';

      await run('anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file, '--dry-run');

      expect(stderr).not.toContain('already exists');
      expect(stdout).toContain('template: GDPR Standard (tpl-gdpr-standard)');
      expect(stdout).not.toContain('rules saved in the store');
    });

    it('answers a dry run with --json alone on stdout: the records it would mask, the fields, the new values only, nothing written', async () => {
      // What an environment's plan reads of a mask resource: the counts, and
      // the fields the org lacks, which it refuses the resource for.
      orgIs('Developer Edition');
      const rows = contactsOf(30, 20);
      const before = rows.map((r) => ({ ...r }));
      const { update } = orgOf(rows);
      const file = join(store, 'rules.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'contact-points',
          rules: [
            { fieldPattern: 'Contact.Email', ruleType: 'hash' },
            { fieldPattern: 'Contact.Nickname__c', ruleType: 'fake' },
          ],
        }),
      );

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--where',
        "LastName LIKE 'Scoped%'",
        '--rules',
        file,
        '--dry-run',
        '--json',
      );

      // A run of these rules would be refused, and a dry run says so by its exit too.
      expect(code).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(rows).toEqual(before);
      const answer = JSON.parse(stdout) as {
        tool: string;
        command: string;
        posted: Array<{ type: string; payload?: Record<string, unknown> }>;
      };
      expect(answer).toMatchObject({ tool: 'sandforge-dataops', command: 'dry-run' });
      const payload = (type: string) => answer.posted.find((m) => m.type === type)?.payload;
      expect(payload('dataops:anonymize:coverage:response')?.['objects']).toEqual([
        expect.objectContaining({ objectApiName: 'Contact', count: 20 }),
      ]);
      const preview = payload('dataops:anonymize:preview:response');
      expect(preview?.['fieldsNotFound']).toEqual([
        { objectApiName: 'Contact', fieldApiName: 'Nickname__c' },
      ]);
      expect(preview?.['objects']).toEqual([
        expect.objectContaining({ objectApiName: 'Contact', fields: ['Email'] }),
      ]);
      // The records' own values stay off stdout: the new ones alone.
      expect(stdout).not.toContain('person1@example.com');
      expect(stdout).toContain('"after"');
      // The terminal's lines go to stderr, the field the org lacks in the words an environment quotes.
      expect(stderr).toContain(`    ${missingFieldLine('Contact', 'Nickname__c')}`);
    });

    it('refuses a run whose rules name a field the org does not show, exit 1, nothing written and no snapshot', async () => {
      // A field hidden from the user: the run masked the rest and ended 0, and
      // a script that masks after a refresh went on with the field in clear.
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      const before = rows.map((r) => ({ ...r }));
      const { update } = orgOf(rows);
      const file = join(store, 'rules.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'contact-points',
          rules: [
            { fieldPattern: 'Contact.Email', ruleType: 'hash' },
            { fieldPattern: 'Contact.Nickname__c', ruleType: 'fake' },
          ],
        }),
      );

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--rules',
        file,
        '--yes',
      );

      expect(code).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(rows).toEqual(before);
      expect(stderr).toMatch(
        /^refused \([A-Z_]+\): .*masks Contact\.Nickname__c, which the org does not show/m,
      );
      expect(stderr).toContain('take the field out of the template. Nothing was masked.');
      expect(stdout).not.toContain('snapshot ');
    });

    it('names a masking’s snapshot so that its store lists it and the retention removes it past its age', async () => {
      // Named after a request id holding a colon, the snapshot read as one
      // object's records: never listed, never removed past its age, the
      // values it held in clear on this machine for good.
      orgIs('Developer Edition');
      orgOf(contactsOf(3, 3));
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(Date.parse('2026-10-01T09:00:00.000Z'));
        await run(
          'anonymize',
          '--org',
          'ORG',
          '--object',
          'Contact',
          '--template',
          'tpl-gdpr-standard',
          '--yes',
        );
        const snapshotId = /snapshot (\S+): 3 record\(s\)/.exec(stdout)?.[1] ?? '';
        expect(snapshotId).toMatch(/-snapshot$/);
        expect(snapshotId).not.toContain(':');

        stderr = '';
        vi.setSystemTime(Date.parse('2026-11-15T09:00:00.000Z'));
        const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];
        const template = ['--template', 'tpl-gdpr-standard'];
        // A dry run says it, and leaves it: the next command still finds it to remove.
        await run(...line, ...template, '--dry-run');
        expect(stderr).toContain(`a run would first delete snapshot ${snapshotId}, taken `);
        stderr = '';
        await run(...line, ...template, '--yes');
        expect(stderr).toContain(`deleted snapshot ${snapshotId}, taken `);
      } finally {
        vi.useRealTimers();
      }
    });

    it('masks the records its filter selects after a snapshot of them, and --restore puts their values back', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(30, 20);
      const before = rows.map((r) => ({ ...r }));
      const { update, upsert } = orgOf(rows);

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--where',
        "LastName LIKE 'Scoped%'",
        '--yes',
      );

      expect(code).toBeUndefined();
      expect(update).toHaveBeenCalledTimes(1);
      expect(stdout).toContain('Anonymization completed: 20 records processed.');
      expect(stdout).toContain('Contact                      counted 20  masked 20  refused 0');
      // Masked: every email of the twenty changed, the ten others untouched.
      expect(rows.slice(0, 20).filter((r, i) => r.Email === before[i].Email)).toEqual([]);
      expect(rows.slice(20)).toEqual(before.slice(20));
      const snapshotId = /snapshot (\S+): 20 record\(s\)/.exec(stdout)?.[1];
      expect(snapshotId).toBeDefined();
      expect(stdout).toContain(`--restore ${snapshotId} --store ${typedWord(store)}`);

      stdout = '';
      const restored = await run('anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes');

      expect(restored).toBeUndefined();
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(rows).toEqual(before);
      expect(stdout).toContain('Rollback completed: 20 records restored');
    });

    it('tells a masking left open in another folder of the values a restore gives back once --masking-store names it, and says where it looks when none does', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      orgOf(rows);
      const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];
      await run(...line, '--template', 'tpl-gdpr-standard', '--yes');
      const snapshotId = /snapshot (\S+): 3 record\(s\)/.exec(stdout)?.[1];
      const folder = join(store, 'other');
      mkdirSync(folder);
      const { listed } = openMasking(fileConfigStore(join(folder, 'snapshots.json')), folder, {
        orgId: 'ORG',
        objectApiName: 'Contact',
        field: 'Email',
        lastId: '003zzzzzzzzzzzz',
        lastActivityAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const restore = ['anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes'];
      const alone = `a masking left stopped is looked for in ${store} alone`;

      stdout = '';
      await run(...restore, '--masking-store', folder, '--json');

      expect(await listed()).toEqual(rows.map((row) => row.Id));
      expect(JSON.parse(stdout)).toMatchObject({ maskingStores: [store, folder] });
      expect(stderr).not.toContain(alone);
      stdout = '';
      await run(...restore, '--rewrite-all');
      expect(stdout).toContain(alone);
      stderr = '';
      expect(await run(...line, '--masking-store', folder, '--dry-run')).toBe(2);
      expect(stderr).toContain('--masking-store goes with --restore');
    });

    it('refuses a restore of a snapshot whose records are gone before it asks, and names the line that takes it off the list', async () => {
      fileConfigStore(join(store, 'snapshots.json')).set(
        'backup:gone-1',
        {
          operationId: 'gone-1',
          orgId: 'ORG',
          objects: [{ objectApiName: 'Contact', recordCount: 2 }],
        },
        'backups',
      );

      const code = await run('anonymize', '--org', 'ORG', '--restore', 'gone-1', '--yes', '--json');

      expect(code).toBe(1);
      expect(stderr).toContain('refused (BACKUP_RECORDS_GONE)');
      expect(stderr).toContain(
        `${commandOf('backup')} --delete gone-1 --store ${typedWord(store)} takes it off the list`,
      );
      expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'BACKUP_RECORDS_GONE' } });
    });

    it('says that --yes answers no to a restore into a sandbox refreshed since, and to answer it in a terminal', async () => {
      // A CI step with --yes was told the restore "was not confirmed", and
      // the only flag it has to confirm with is the one that said no.
      orgIs('Developer Edition');
      const rows = contactsOf(5, 5);
      const { update, upsert, query } = orgOf(rows);
      await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );
      expect(update).toHaveBeenCalledTimes(1);
      const snapshotId = /snapshot (\S+): 5 record\(s\)/.exec(stdout)?.[1];
      expect(snapshotId).toBeDefined();
      // Refreshed since: the alias reaches another org.
      const read = query.getMockImplementation()!;
      query.mockImplementation(async (soql: string) =>
        soql === 'SELECT Id FROM Organization'
          ? { records: [{ Id: '00D000000000002AAA' }], done: true, totalSize: 1 }
          : read(soql),
      );

      const code = await run('anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes');

      expect(code).toBe(1);
      expect(upsert).not.toHaveBeenCalled();
      expect(stderr).toContain(
        '--yes does not answer this question: it is answered yes only when typed in a terminal. ' +
          'Run the same line without --yes in a terminal to answer it',
      );
    });

    it('takes --object in any case, as Salesforce takes an object: contact masks the contacts', async () => {
      // Taken by the line and missed by the handler, `--object contact`
      // counted nothing, said there was nothing to mask, and exited 0 on an
      // org full of contacts.
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      const before = rows.map((r) => ({ ...r }));
      const { update } = orgOf(rows);

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'contact',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );

      expect(code).toBeUndefined();
      expect(stdout).not.toContain('Nothing to mask');
      expect(stdout).toContain('Contact                      counted 3  masked 3  refused 0');
      expect(update).toHaveBeenCalledTimes(1);
      expect(rows.filter((r, i) => r.Email === before[i].Email)).toEqual([]);
    });

    it('refuses a run whose object the org would not count, exit 1, where it said there was nothing to mask', async () => {
      // A filter on a field field-level security hides: the count the org
      // refused was taken for none, and the line exited 0 having read and
      // written nothing.
      orgIs('Developer Edition');
      const { update } = orgOf(contactsOf(3, 3), (soql) =>
        soql.includes('Birthdate')
          ? Object.assign(
              new Error("INVALID_FIELD: No such column 'Birthdate' on entity 'Contact'."),
              { errorCode: 'INVALID_FIELD' },
            )
          : undefined,
      );

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--where',
        'Birthdate < 2000-01-01',
        '--template',
        'tpl-ccpa-california',
        '--yes',
      );

      expect(code).toBe(1);
      expect(stdout).not.toContain('Nothing to mask');
      expect(stdout).toContain("No such column 'Birthdate' on entity 'Contact'.");
      expect(stderr).toContain(
        'Contact: the org did not count the records a run would mask, so nothing was masked',
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('exits 1 from a dry run whose run stops at an object the org would not count nor read, as the run then does', async () => {
      orgIs('Developer Edition');
      const { update } = orgOf(contactsOf(3, 3), (soql) =>
        /\bFROM Lead\b/.test(soql)
          ? Object.assign(new Error("INVALID_TYPE: sObject type 'Lead' is not supported."), {
              errorCode: 'INVALID_TYPE',
            })
          : undefined,
      );
      const file = join(store, 'rules.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'Emails',
          rules: [
            { fieldPattern: 'Contact.Email', ruleType: 'nullify' },
            { fieldPattern: 'Lead.Email', ruleType: 'nullify' },
          ],
        }),
      );

      expect(await run('anonymize', '--org', 'ORG', '--rules', file, '--dry-run')).toBe(1);
      expect(stdout).toContain('  Contact: 3 record(s) to mask');
      expect(stdout).toContain(
        '  Lead: an unknown number of record(s) to mask\n' +
          '    not counted by the org: a run stops at its count and masks nothing\n' +
          "    not read: INVALID_TYPE: sObject type 'Lead' is not supported.",
      );

      expect(await run('anonymize', '--org', 'ORG', '--rules', file, '--yes')).toBe(1);
      expect(update).not.toHaveBeenCalled();
    });

    it('exits 1 from a dry run whose run is refused a field the user may read and not edit, and says so', async () => {
      // Shown read-only, the field passed the dry run at exit 0, and the run
      // was then refused, CRUD_FLS_DENIED.
      orgIs('Developer Edition');
      const { update } = orgOf(contactsOf(3, 3), undefined, ['Email']);
      const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];

      expect(await run(...line, '--template', 'tpl-gdpr-standard', '--dry-run')).toBe(1);
      expect(stdout).toContain(notWritableLine('Contact', 'Email'));

      expect(await run(...line, '--template', 'tpl-gdpr-standard', '--yes')).toBe(1);
      expect(stdout).toContain('CRUD_FLS_DENIED: nothing was written');
      expect(update).not.toHaveBeenCalled();
    });

    it('stops a run at Ctrl-C before its next page, keeps what it masked to resume, and exits 130', async () => {
      // Killed outright, a run left no entry in the audit trail and no
      // checkpoint, its records half masked and nothing to say which.
      orgIs('Developer Edition');
      const rows = contactsOf(700, 700);
      const { update } = orgOf(rows);
      update.mockImplementationOnce(async (batch: Array<Record<string, unknown>>) => {
        process.emit('SIGINT');
        return batch.map((sent) => {
          Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
          return { success: true, id: sent.Id };
        });
      });

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );

      expect(code).toBe(130);
      expect(stdout).toContain('Anonymization cancelled');
      expect(stderr).toContain(maskingInterruptedLine());
      const masked = rows.filter((r) => !String(r.Email).startsWith('person')).length;
      expect(masked).toBeGreaterThan(0);
      expect(masked).toBeLessThan(700);
      expect(process.listenerCount('SIGINT')).toBe(0);

      stdout = '';
      process.exitCode = undefined;
      const resumed = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--resume',
        '--yes',
      );
      expect(resumed).toBeUndefined();
      expect(rows.filter((r) => String(r.Email).startsWith('person'))).toEqual([]);
    });

    it('stops a run at a SIGTERM the same way, exits 143, and says a second signal ends it, where nobody is there to press Ctrl-C', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(700, 700);
      const { update } = orgOf(rows);
      update.mockImplementationOnce(async (batch: Array<Record<string, unknown>>) => {
        process.emit('SIGTERM');
        return batch.map((sent) => ({ success: true, id: sent.Id }));
      });

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );

      expect(code).toBe(143);
      expect(stderr).toContain(
        'interrupted: the masking stops before its next page, and says what it masked ' +
          '(a second signal ends it at once)\n',
      );
      expect(stderr).not.toContain('Ctrl-C again');
    });

    it('stopped as its last page goes in, looks for no record created while it went, and exits 143', async () => {
      // Every contact it read masked, one a user created meanwhile may keep
      // its values: the stop cut the count of those, and the run with it.
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      const { update } = orgOf(rows);
      const answers = update.getMockImplementation()!;
      update.mockImplementationOnce(async (batch) => {
        process.emit('SIGTERM');
        return answers(batch);
      });
      const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];

      const code = await run(...line, '--template', 'tpl-gdpr-standard', '--yes');

      expect(code).toBe(143);
      expect(rows.filter((r) => String(r.Email).startsWith('person'))).toEqual([]);
      expect(stdout).toContain('could not check whether records were created in Contact');
      expect(stderr).toContain(maskingInterruptedLine());
      expect(stderr).not.toContain('the stop cut nothing');
    });

    it('ends as its work did when the stop comes once it looked at every record, unless a verification was asked: 0, then 143 and the line that makes it', async () => {
      // A masking that was through ended on 143, and a pipeline masked again.
      const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];
      const how = ['--template', 'tpl-gdpr-standard', '--yes'];
      for (const verify of [[], ['--verify']]) {
        orgIs('Developer Edition');
        orgOf(contactsOf(3, 3));
        stdout = '';
        stderr = '';
        process.exitCode = undefined;
        let stopped = false;
        vi.mocked(process.stdout.write).mockImplementation((chunk: string | Uint8Array) => {
          stdout += String(chunk);
          if (!stopped && String(chunk).includes('masked 3')) {
            stopped = true;
            process.emit('SIGTERM');
          }
          return true;
        });

        const code = await run(...line, ...how, ...verify);

        expect(stopped).toBe(true);
        const [, kept] = /snapshot (\S+): 3 record\(s\)/.exec(stdout) ?? [];
        expect(kept).toBeDefined();
        if (verify.length === 0) {
          expect(code ?? 0).toBe(0);
          expect(stderr).toContain(
            'the stop cut nothing of the masking short: it ends as it would have without it',
          );
        } else {
          expect(code).toBe(143);
          expect(stderr).toContain(
            verificationNotMadeLine(
              `${commandOf('dataops')} verify --org ORG --backup ${kept} --store ${typedWord(store)}`,
            ),
          );
          process.exitCode = undefined;
          // The line it names makes the verification.
          expect((await run('verify', '--org', 'ORG', '--backup', kept)) ?? 0).toBe(0);
        }
        expect(process.listenerCount('SIGTERM')).toBe(0);
      }
    });

    it('ends a restore as its work did when the stop comes as its last batch goes in: exit 0', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(20, 20);
      const before = rows.map((r) => ({ ...r }));
      const { upsert } = orgOf(rows);
      const line = ['anonymize', '--org', 'ORG'];
      await run(...line, '--object', 'Contact', '--template', 'tpl-gdpr-standard', '--yes');
      const snapshotId = /snapshot (\S+): 20 record\(s\)/.exec(stdout)?.[1];
      upsert.mockImplementationOnce(async (batch: Array<Record<string, unknown>>) => {
        process.emit('SIGTERM');
        return batch.map((sent) => {
          Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
          return { success: true, id: sent.Id };
        });
      });

      const code = await run(...line, '--restore', snapshotId!, '--yes');

      expect(code ?? 0).toBe(0);
      expect(rows).toEqual(before);
      expect(stderr).toContain(
        'the stop cut nothing of the restore short: it ends as it would have without it',
      );
      expect(stderr).not.toContain('stopped before it was through');
      expect(process.listenerCount('SIGTERM')).toBe(0);
    });

    it('stops a restore at Ctrl-C before its next batch, says what it restored, and the same line puts back the rest', async () => {
      // Its Ctrl-C reached a restore with no stop, and the process died part way.
      orgIs('Developer Edition');
      const rows = contactsOf(700, 700);
      const before = rows.map((r) => ({ ...r }));
      const { upsert } = orgOf(rows);
      await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );
      const snapshotId = /snapshot (\S+): 700 record\(s\)/.exec(stdout)?.[1];
      expect(snapshotId).toBeDefined();
      upsert.mockImplementationOnce(async (batch: Array<Record<string, unknown>>) => {
        process.emit('SIGINT');
        return batch.map((sent) => {
          Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
          return { success: true, id: sent.Id };
        });
      });

      stdout = '';
      const code = await run('anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes');

      expect(code).toBe(130);
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(stdout).toContain('Rollback cancelled: 200 records restored before the cancel');
      expect(stderr).toContain(
        restoreInterruptedLine(
          'pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org ORG ' +
            `--restore ${snapshotId} --store ${typedWord(store)}`,
        ),
      );
      expect(rows.filter((r, i) => r.Email === before[i].Email)).toHaveLength(200);
      expect(process.listenerCount('SIGINT')).toBe(0);

      stdout = '';
      process.exitCode = undefined;
      expect(
        await run('anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes'),
      ).toBeUndefined();
      expect(rows).toEqual(before);
    });

    describe('a restore whose session ends before it writes', () => {
      /** A masked org, and the line that puts its snapshot back, `--json` with it. */
      async function masked() {
        orgIs('Developer Edition');
        const org = orgOf(contactsOf(3, 3));
        await run(
          'anonymize',
          '--org',
          'ORG',
          '--object',
          'Contact',
          '--template',
          'tpl-gdpr-standard',
          '--yes',
        );
        const snapshotId = /snapshot (\S+): 3 record\(s\)/.exec(stdout)?.[1];
        stdout = '';
        stderr = '';
        process.exitCode = undefined;
        onTestFinished(forgetRefusedSessions);
        const restore = ['anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes', '--json'];
        return { ...org, restore };
      }

      it('is refused for it in its JSON, before what the org could not be asked about', async () => {
        const { upsert, restore } = await masked();
        orgRuns.sessionEnds = true;

        expect(await run(...restore)).toBe(1);

        expect(upsert).not.toHaveBeenCalled();
        const answered = JSON.parse(stdout) as {
          refused?: { code: string; message: string };
          alsoRefused?: Array<{ code: string }>;
        };
        expect(answered.refused?.code).toBe('SESSION_REFUSED');
        expect(answered.refused?.message).toContain('sf org login web --alias ORG');
        expect(answered.alsoRefused?.map(({ code }) => code)).toEqual([
          'AUTOMATION_NOT_ACCEPTED',
          'EMAILS_NOT_ACCEPTED',
        ]);
        expect(stderr).toMatch(
          /refused \(SESSION_REFUSED\): ORG stopped taking [^\n]*\nrefused \(AUTOMATION_NOT_ACCEPTED\): /,
        );
      });

      it('is refused for it when the org did not answer at all', async () => {
        const { upsert, restore } = await masked();
        vi.mocked(getJsforceConnection).mockImplementationOnce(() => {
          noteRefusedSession({ org: 'ORG', alias: 'ORG', renewal: sessionRenewedWords('ORG') });
          return Promise.reject(new Error(SESSION_ENDED));
        });

        expect(await run(...restore)).toBe(1);

        expect(upsert).not.toHaveBeenCalled();
        const answered = JSON.parse(stdout) as Record<string, unknown>;
        expect(answered).toMatchObject({ refused: { code: 'SESSION_REFUSED' } });
        expect(answered).not.toHaveProperty('alsoRefused');
      });

      it('names the flag alone while the session holds', async () => {
        const { restore } = await masked();
        orgRuns.objects = [
          {
            objectApiName: 'Contact',
            flows: [
              {
                apiName: 'Notify_Owner',
                label: 'Notify Owner',
                timing: 'afterSave',
                startsOn: 'update',
                condition: 'read',
                permissions: [],
              },
            ],
            triggers: [],
          },
        ];

        expect(await run(...restore)).toBe(1);

        const answered = JSON.parse(stdout) as Record<string, unknown>;
        expect(answered).toMatchObject({ refused: { code: 'AUTOMATION_NOT_ACCEPTED' } });
        expect(answered).not.toHaveProperty('alsoRefused');
      });
    });

    it('writes every row of a snapshot back with --rewrite-all, as sandforge-backup does', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(30, 20);
      const { upsert } = orgOf(rows);
      await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--where',
        "LastName LIKE 'Scoped%'",
        '--yes',
      );
      const snapshotId = /snapshot (\S+): 20 record\(s\)/.exec(stdout)?.[1];
      // Put back once: every row now holds the snapshot's values.
      await run('anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes');
      upsert.mockClear();

      stdout = '';
      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--restore',
        snapshotId!,
        '--rewrite-all',
        '--yes',
      );

      expect(code).toBeUndefined();
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0][0]).toHaveLength(20);
      expect(stdout).toContain(', every row written back…');
      expect(stdout).toContain('Rollback completed: 20 records restored');
    });

    it('reads --include-changed with a restore alone, and the retention in days', () => {
      const restore = parseArgs(
        argv('anonymize', '--org', 'O', '--restore', 'snap-1', '--include-changed'),
      );
      expect(restore).toMatchObject({ mode: 'restore', includeChanged: true });
      expect(
        parseArgs(argv('anonymize', '--org', 'O', '--restore', 'snap-1', '--max-age-days', '0')),
      ).toMatchObject({ includeChanged: false, maxAgeDays: 0 });
      expect(() =>
        parseArgs(
          argv(
            'anonymize',
            '--org',
            'O',
            '--object',
            'Contact',
            '--template',
            't',
            '--include-changed',
          ),
        ),
      ).toThrow(ExitCalled);
      expect(stderr).toContain('--include-changed goes with --restore.');
    });

    it('hands --include-changed to the restore of a snapshot', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(30, 20);
      orgOf(rows);
      await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--where',
        "LastName LIKE 'Scoped%'",
        '--yes',
      );
      const snapshotId = /snapshot (\S+): 20 record\(s\)/.exec(stdout)?.[1];
      stdout = '';

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--restore',
        snapshotId!,
        '--include-changed',
        '--yes',
        '--json',
      );

      expect(code).toBeUndefined();
      expect(stdout).toContain('"includeChanged": true');
    });

    it('refuses --rewrite-all without a restore', () => {
      expect(() =>
        parseArgs(
          argv(
            'anonymize',
            '--org',
            'O',
            '--object',
            'Contact',
            '--template',
            't',
            '--rewrite-all',
          ),
        ),
      ).toThrow(ExitCalled);
      expect(stderr).toContain('--rewrite-all goes with --restore.');
    });

    it('exits 3 when it left records unmasked, their personal data still in the org', async () => {
      // It exited 0 "read the summary for records left unmasked": a pipeline
      // that masks after a refresh went on as if it had masked everything.
      orgIs('Developer Edition');
      const rows = contactsOf(5, 5);
      const { update } = orgOf(rows);
      update.mockImplementation(async (batch: Array<Record<string, unknown>>) =>
        batch.map((sent, i) => {
          if (i === 0) {
            return {
              success: false,
              id: sent.Id,
              errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'no' }],
            };
          }
          Object.assign(rows.find((r) => r.Id === sent.Id) ?? {}, sent);
          return { success: true, id: sent.Id };
        }),
      );

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );

      expect(code).toBe(3);
      // Refused by a rule of the org, which would refuse it again as things stand.
      expect(stdout).toContain('Once the org takes what it refused: the same line with --resume');
    });

    it('exits 3 when a contact was created after its snapshot was read, names it, and says the line that masks it alone', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      const late = rows.pop() ?? {};
      const before = { ...late };
      const { update } = orgOf(rows, (soql) => {
        // The read of the rows to mask, once the snapshot is read.
        if (soql.includes(' ORDER BY Id LIMIT ') && !rows.includes(late)) rows.push(late);
        return undefined;
      });
      const line = ['--template', 'tpl-gdpr-standard', '--yes', '--json'];

      const code = await run('anonymize', '--org', 'ORG', '--object', 'Contact', ...line);

      expect(code).toBe(3);
      expect(late).toEqual(before);
      const answered = (
        JSON.parse(stdout) as { posted: Array<{ type: string; payload: unknown }> }
      ).posted.find((m) => m.type === 'dataops:anonymize:response')?.payload;
      expect(answered).toMatchObject({
        recordsNotInSnapshot: 1,
        objects: [{ objectApiName: 'Contact', notInSnapshot: 1, notInSnapshotIds: [late.Id] }],
      });
      expect(stderr).toContain('not in the snapshot 1');
      expect(stderr).not.toContain('A resume masks only');
      const alone = ['--object', 'Contact', '--where', `Id IN ('${String(late.Id)}')`];
      expect(stderr).toContain(
        ['anonymize', '--org', 'ORG', ...line, '--store', store, ...alone]
          .map((word) => typedWord(word))
          .join(' '),
      );

      // That line, as typed: the contact alone is masked, the others not again.
      update.mockClear();
      process.exitCode = undefined;
      expect((await run('anonymize', '--org', 'ORG', ...line, ...alone)) ?? 0).toBe(0);
      expect(update.mock.calls.flatMap(([batch]) => batch.map((sent) => sent.Id))).toEqual([
        late.Id,
      ]);
      expect(late.Email).not.toBe(before.Email);
    });

    it('exits 3 when a contact was created once the run had read past where it stands, and says the line that masks it alone', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      const [late] = rows.splice(1, 1);
      const before = { ...late };
      const { update } = orgOf(rows);
      const written = update.getMockImplementation()!;
      update.mockImplementationOnce(async (batch) => {
        rows.push(Object.assign(late, { CreatedDate: new Date().toISOString() }));
        return written(batch);
      });
      const line = ['anonymize', '--org', 'ORG', '--template', 'tpl-gdpr-standard', '--yes'];

      expect(await run(...line, '--object', 'Contact')).toBe(3);

      expect(late.Email).toBe(before.Email);
      expect(stdout).toContain('1 record(s) keep their values (Contact 1)');
      const alone = ['--object', 'Contact', '--where', `Id IN ('${String(late.Id)}')`];
      expect(stdout).toContain(alone.map((word) => typedWord(word)).join(' '));

      process.exitCode = undefined;
      expect((await run(...line, ...alone)) ?? 0).toBe(0);
      expect(late.Email).not.toBe(before.Email);
    });

    it('says how many of those left the user it writes as created, and names the mute, but to an environment, which takes none', async () => {
      orgIs('Developer Edition');
      const line = ['anonymize', '--org', 'ORG', '--template', 'tpl-gdpr-standard', '--yes'];
      /** A masking behind which a flow its updates start creates one contact, and a colleague another. */
      const withFlow = async (...more: string[]): Promise<void> => {
        const rows = contactsOf(5, 5).map((r) => ({ ...r, CreatedById: '005000000000002AAA' }));
        const [made, added] = rows.splice(0, 2) as Array<Record<string, unknown>>;
        const { update } = orgOf(rows);
        const written = update.getMockImplementation()!;
        update.mockImplementationOnce(async (batch) => {
          const CreatedDate = new Date().toISOString();
          rows.push(Object.assign(made, { CreatedDate, CreatedById: RUN_USER }) as never);
          rows.push(Object.assign(added, { CreatedDate }) as never);
          return written(batch);
        });
        expect(await run(...line, '--object', 'Contact', ...more)).toBe(3);
        process.exitCode = undefined;
      };

      await withFlow();

      expect(stdout).toContain(
        'not in the snapshot 2, of which 1 created by the user this run writes as',
      );
      expect(stdout).toContain(
        'Of the records left, 1 were created by the user this run writes as (Contact 1)',
      );
      expect(stdout).toContain('With --mute-automation, the automation the org has a bypass for');

      stdout = '';
      await withFlow('--json');
      expect(JSON.parse(stdout)).toMatchObject({
        posted: expect.arrayContaining([
          expect.objectContaining({
            payload: expect.objectContaining({
              objects: [expect.objectContaining({ notInSnapshot: 2, createdByRunUser: 1 })],
            }),
          }),
        ]),
      });

      stdout = '';
      vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
      try {
        await withFlow();
      } finally {
        vi.unstubAllEnvs();
      }
      expect(stdout).toContain('Turn off what makes them while the masking runs.');
      expect(stdout).not.toContain('--mute-automation');
    });

    it('exits 3, every contact masked, when the org refuses to say what was created during the run, and 0 once it answers', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      let refuses = true;
      orgOf(rows, (soql) =>
        refuses && soql.includes('CreatedDate >= ') ? new Error('QUERY_TIMEOUT') : undefined,
      );
      const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];
      const how = ['--template', 'tpl-gdpr-standard', '--yes'];

      expect(await run(...line, ...how, '--json')).toBe(3);

      const answered = (
        JSON.parse(stdout) as { posted: Array<{ type: string; payload: unknown }> }
      ).posted.find((m) => m.type === 'dataops:anonymize:response')?.payload;
      expect(answered).toMatchObject({
        status: 'partial',
        recordsNotMasked: 0,
        lateNotCounted: ['Contact'],
      });
      expect(stderr).toContain(
        'could not check whether records were created in Contact (QUERY_TIMEOUT)',
      );
      expect(stderr).toContain('Run it again to know');
      // Nothing is left for a resume, nor is there an Id to name.
      expect(stderr).not.toContain('--resume');
      expect(rows.filter((r) => String(r.Email).startsWith('person'))).toEqual([]);

      refuses = false;
      process.exitCode = undefined;
      expect((await run(...line, ...how)) ?? 0).toBe(0);
    });

    it('exits 3, every contact masked, when the org would not read the posts --purge-history deletes, and --resume deletes them', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      const { update } = orgOf(rows);
      const conn = (await getJsforceConnection('ORG', {} as never, {} as never)) as never;
      let answers = false;
      const feed = followInFeed(conn, {
        ...{ objectApiName: 'Contact', fields: ['LastName'] },
        recordOf: (id) => rows.find((row) => row.Id === id),
        readRefused: () => (answers ? undefined : 'QUERY_TIMEOUT: too long'),
      });
      const changes = [{ FieldName: 'Contact.LastName', OldValue: 'Real', NewValue: 'Scoped1' }];
      feed.post({ ParentId: String(rows[0]!.Id), changes });
      const scope = ['--org', 'ORG', '--template', 'tpl-gdpr-standard', '--object', 'Contact'];
      const line = ['anonymize', ...scope, '--purge-history'];

      expect(await run(...line, '--yes')).toBe(3);

      expect(stdout).toMatch(
        /feed posts {4}ContactFeed +deleted 0 {2}refused 0 {2}left not known {2}not known for 3 masked record\(s\): QUERY_TIMEOUT: too long/,
      );
      expect(stdout).toContain(
        'A resume deletes what this run left of the history and the feed: the same line with ' +
          '--resume',
      );
      expect(rows.some((row) => String(row.LastName).startsWith('Scoped'))).toBe(false);

      answers = true;
      stdout = '';
      process.exitCode = undefined;
      await run(...line, '--resume', '--dry-run');
      expect(stdout).toContain(
        'Contact: deletes what field history and the feed still hold of 3 record(s) it masked',
      );
      const calls = update.mock.calls.length;
      process.exitCode = undefined;
      expect((await run(...line, '--resume', '--yes')) ?? 0).toBe(0);
      expect(feed.posts).toEqual([]);
      expect(update).toHaveBeenCalledTimes(calls);
    });

    it('exits 3, every contact masked, when the org refuses to say whom their texts are about, and names the object', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      for (const [i, row] of rows.entries()) {
        Object.assign(row, { Description: 'Met Scoped1', ReportsToId: rows[(i + 1) % 3]!.Id });
      }
      orgOf(rows, (soql) =>
        / ReportsToId FROM /.test(soql) ? new Error('INSUFFICIENT_ACCESS: no access') : undefined,
      );
      const { describe: described } = (await getJsforceConnection(
        'ORG',
        {} as never,
        {} as never,
      )) as unknown as { describe: () => Promise<{ fields: Array<Record<string, unknown>> }> };
      const { fields } = await described();
      const like = fields.find((field) => field.name === 'Department');
      // The other fields that template masks, empty here, its text and the lookup at whom it names.
      const others =
        'Description MobilePhone HomePhone OtherPhone Fax Birthdate MailingLatitude ' +
        'MailingLongitude OtherStreet OtherCity OtherPostalCode OtherLatitude OtherLongitude ' +
        'AssistantName AssistantPhone';
      fields.push(...others.split(' ').map((name) => ({ ...like, name, label: name })), {
        ...like,
        name: 'ReportsToId',
        type: 'reference',
        referenceTo: ['Contact'],
      });
      const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];

      expect(await run(...line, '--template', 'tpl-gdpr-complete', '--yes', '--json')).toBe(3);

      const answered = (
        JSON.parse(stdout) as { posted: Array<{ type: string; payload: unknown }> }
      ).posted.find((m) => m.type === 'dataops:anonymize:response')?.payload;
      expect(answered).toMatchObject({
        status: 'partial',
        recordsNotMasked: 0,
        namesNotRead: ['Contact'],
      });
      expect(stderr).toContain(
        'The org refused to give, in Contact, whom the texts of this masking are about',
      );
      expect(rows.filter((r) => String(r.Email).startsWith('person'))).toEqual([]);
    });

    it('exits 3 when a lead came into an org that held none as the run counted them, names it, and says the line that masks it alone', async () => {
      orgIs('Developer Edition');
      const { update, rows } = personAccountOrg();
      const [lead] = rows.Lead;
      const before = { ...lead };
      rows.Lead = [];
      update.mockImplementation(async (batch) => {
        if (rows.Lead.length === 0) rows.Lead.push(lead);
        return batch.map((sent) => {
          Object.assign(
            Object.values(rows)
              .flat()
              .find((r) => r.Id === sent.Id) ?? {},
            sent,
          );
          return { success: true, id: sent.Id };
        });
      });
      const line = ['anonymize', '--org', 'ORG', '--template', 'tpl-ccpa-california', '--yes'];

      const code = await run(...line);

      expect(code).toBe(3);
      expect(lead).toEqual(before);
      expect(stdout).toContain('1 record(s) keep their values (Lead 1)');
      const alone = ['--object', 'Lead', '--where', `Id IN ('${String(lead.Id)}')`];
      expect(stdout).toContain(alone.map((word) => typedWord(word)).join(' '));

      process.exitCode = undefined;
      expect((await run(...line, ...alone)) ?? 0).toBe(0);
      expect(lead.Email).not.toBe(before.Email);
    });

    it('exits 3 from the resume too while a contact the run before it left keeps its values, and names it; 0 once it is deleted', async () => {
      for (const deleted of [false, true]) {
        rmSync(store, { recursive: true, force: true });
        orgIs('Developer Edition');
        const rows = contactsOf(700, 700);
        const [late] = rows.splice(99, 1);
        let created = false;
        const { update } = orgOf(rows, (soql) => {
          if (soql.includes(' ORDER BY Id LIMIT ') && !created) {
            created = true;
            rows.splice(99, 0, late);
          }
          return undefined;
        });
        const answers = update.getMockImplementation()!;
        update.mockImplementationOnce(async (batch) => {
          process.emit('SIGINT');
          return answers(batch);
        });
        const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];
        const how = ['--template', 'tpl-gdpr-standard', '--yes', '--json'];
        expect(await run(...line, ...how)).toBe(130);
        if (deleted) rows.splice(99, 1);

        stdout = '';
        stderr = '';
        process.exitCode = undefined;
        const code = await run(...line, ...how, '--resume');

        expect(code ?? 0).toBe(deleted ? 0 : 3);
        const answered = (
          JSON.parse(stdout) as { posted: Array<{ type: string; payload: unknown }> }
        ).posted.find((m) => m.type === 'dataops:anonymize:response')?.payload;
        expect(answered).toMatchObject(
          deleted
            ? { status: 'success', recordsNotMasked: 0 }
            : {
                status: 'partial',
                recordsNotMasked: 1,
                recordsNotInSnapshot: 1,
                objects: [{ objectApiName: 'Contact', notInSnapshotIds: [late.Id] }],
              },
        );
        expect(rows.filter((r) => String(r.Email).startsWith('person'))).toEqual(
          deleted ? [] : [late],
        );
      }
    });

    it('exits 1, no contact written, when the file of its snapshot is lost before it reads it back, and says so under its own code', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(2, 2);
      const { update } = orgOf(rows);
      const batches = vi
        .spyOn(BackupRecordStore.prototype, 'batches')
        .mockImplementationOnce(async () => null);
      const line = ['--org', 'ORG', '--object', 'Contact', '--template', 'tpl-gdpr-standard'];

      expect(await run('anonymize', ...line, '--yes', '--json')).toBe(1);

      expect(batches).toHaveBeenCalled();
      batches.mockRestore();
      expect(update).not.toHaveBeenCalled();
      const { posted } = JSON.parse(stdout) as {
        posted: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      const said = posted.find((m) => m.type === 'dataops:error')?.payload;
      expect(said).toMatchObject({ code: 'SNAPSHOT_DAMAGED', recordsNotMasked: 2 });
      expect(said?.message).toContain('holds none of the 2');
      expect(`${stdout}${stderr}`).not.toContain('UNKNOWN');
    });

    it('exits 1 from a resume, and from its dry run, whose snapshot lost its file, saying why; the line it names masks every contact: 0', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(700, 700);
      const { update } = orgOf(rows);
      const answers = update.getMockImplementation()!;
      update.mockImplementationOnce(async (batch) => {
        process.emit('SIGINT');
        return answers(batch);
      });
      const line = ['anonymize', '--org', 'ORG', '--object', 'Contact'];
      const how = ['--template', 'tpl-gdpr-standard', '--yes'];
      expect(await run(...line, ...how)).toBe(130);
      for (const file of readdirSync(join(store, 'backups'))) rmSync(join(store, 'backups', file));
      const masked = rows.filter((r) => !String(r.Email).startsWith('person')).length;

      for (const dryRun of [['--dry-run'], []]) {
        stderr = '';
        process.exitCode = undefined;
        expect(await run(...line, ...how, '--resume', ...dryRun)).toBe(1);
        expect(stderr).toContain('holds none of the 700');
        expect(stderr).toContain('the same line without --resume masks every record');
      }
      expect(rows.filter((r) => !String(r.Email).startsWith('person'))).toHaveLength(masked);

      process.exitCode = undefined;
      expect((await run(...line, ...how)) ?? 0).toBe(0);
      expect(rows.filter((r) => String(r.Email).startsWith('person'))).toEqual([]);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'exits 3 when its store takes no more as it ends, every contact masked, and a verification of its snapshot says incomplete',
      async () => {
        orgIs('Developer Edition');
        const { update } = orgOf(contactsOf(2, 2));
        const answers = update.getMockImplementation()!;
        update.mockImplementationOnce(async (batch) => {
          chmodSync(store, 0o500);
          return answers(batch);
        });
        const line = ['--org', 'ORG', '--object', 'Contact', '--template', 'tpl-gdpr-standard'];

        let code: number | undefined;
        try {
          code = await run('anonymize', ...line, '--yes');
        } finally {
          chmodSync(store, 0o700);
        }

        expect(code).toBe(3);
        expect(stdout).toContain('could not be told what the run left');
        const backup = / (\S+-snapshot)\b/.exec(stdout)?.[1] ?? '';
        stdout = '';
        process.exitCode = undefined;
        expect(await run('verify', '--org', 'ORG', '--backup', backup)).toBe(1);
        expect(stdout).toContain('Incomplete');
        expect(stdout).not.toContain('No value left');
      },
    );

    it('says in a dry run that a run would be refused when an object holds more records than a snapshot holds, naming --slices: exit 1', async () => {
      // The refusal came after the guard and the snapshot's read, and named
      // the editor's setting, which a command line has none of; then it sent
      // the user to cut the object by hand with --where, run after run.
      orgIs('Developer Edition');
      const rows = contactsOf(150, 150);
      const { update } = orgOf(rows);

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--max-records',
        '100',
        '--dry-run',
      );

      expect(code).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(stdout).toContain(
        '  a run would be refused: Contact holds 150 record(s), more than the 100 a snapshot ' +
          'holds of one object: --slices masks it in 2 slices, each backed up just before it is ' +
          'masked (the same line with --slices shows their plan), or narrow the run with --where',
      );
      expect(stdout + stderr).not.toContain('sandforge.backup.maxRecordsPerObject');
    });

    it('refuses a run whose snapshot could not hold every record before it reads it, in the words of the handler that refuses it, naming --slices: exit 1, nothing masked', async () => {
      // The line refused it before the handler did, in words of its own that
      // sent the user to cut the object by hand: two refusals of one thing.
      orgIs('Developer Edition');
      const rows = contactsOf(150, 150);
      const before = rows.map((r) => ({ ...r }));
      const { update, query } = orgOf(rows);

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--max-records',
        '100',
        '--yes',
      );

      expect(code).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(rows).toEqual(before);
      expect(stdout + stderr).toContain(
        'Nothing was masked: Contact holds 150 record(s), more than the 100 a snapshot holds of ' +
          'one object. Give --slices to mask Contact in 2 slices, each with its own snapshot (the ' +
          'same line with --dry-run shows the plan), --max-records up to 1000000 (this run held ' +
          '100), or narrow the run with --where.',
      );
      // Said once: the handler's refusal, not the line's beside it.
      expect((stdout + stderr).match(/Nothing was masked/g)).toHaveLength(1);
      expect(stdout + stderr).not.toContain('sandforge.backup.maxRecordsPerObject');
      // The snapshot was never read: no page of the contacts' masked fields.
      expect(
        query.mock.calls.some(([soql]) => String(soql).startsWith('SELECT Id, FirstName')),
      ).toBe(false);
    });

    it('stops a run asked without --yes and with no terminal to answer: exit 2, nothing masked', async () => {
      // Its question waited for a terminal a CI step does not have.
      orgIs('Developer Edition');
      const rows = contactsOf(5, 5);
      const before = rows.map((r) => ({ ...r }));
      const { update } = orgOf(rows);

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
      );

      expect(code).toBe(2);
      expect(update).not.toHaveBeenCalled();
      expect(rows).toEqual(before);
      expect(stderr).toContain('no terminal to answer: give --yes');
      expect(stdout).not.toContain('Mask 5 record(s)');
    });

    it('refuses --dry-run=true, which it dropped and masked for real, before any org is reached', () => {
      const { code, message } = refuse(
        'anonymize',
        '--org',
        'ORG',
        '--template',
        'tpl-gdpr-standard',
        '--dry-run=true',
      );
      expect(code).toBe(2);
      expect(message).toContain('"--dry-run=true" is not read');
      expect(loadOrg).not.toHaveBeenCalled();
    });

    it('refuses a production org, and neither writes nor keeps a snapshot', async () => {
      orgIs('Enterprise Edition');
      const rows = contactsOf(5, 5);
      const before = rows.map((r) => ({ ...r }));
      const { update } = orgOf(rows);

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );

      expect(code).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(rows).toEqual(before);
      // Typed before the handler: refused under its code, never as a cancel by the user.
      expect(stderr).toContain(
        'refused (PRODUCTION_TARGET): ORG is a production org (its Organization record says ' +
          'IsSandbox false, edition Enterprise Edition): sandforge dataops writes to sandboxes ' +
          'and Developer Edition orgs only. Nothing was written; --dry-run, which only reads, ' +
          'runs against it.',
      );
      expect(`${stdout}${stderr}`).not.toContain('cancelled by user');
      expect(stdout).not.toContain('snapshot ');
    });

    it('says in a dry run of a production org that a run would be refused there, exit 1, under its code', async () => {
      orgIs('Enterprise Edition');
      const { update } = orgOf(contactsOf(5, 5));

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--dry-run',
        '--json',
      );

      expect(code).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(stderr).toContain(
        '  a real run would be refused (PRODUCTION_TARGET): ORG is a production org',
      );
      const answer = JSON.parse(stdout) as { wouldBeRefusedCodes?: string[] };
      expect(answer.wouldBeRefusedCodes).toEqual(['PRODUCTION_TARGET']);
    });

    it('refuses a restore into a production org', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      const { upsert } = orgOf(rows);
      await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );
      const snapshotId = /snapshot (\S+): 3 record\(s\)/.exec(stdout)?.[1];

      orgIs('Enterprise Edition');
      stdout = '';
      stderr = '';
      const code = await run('anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes');

      expect(code).toBe(1);
      expect(upsert).not.toHaveBeenCalled();
      // Typed by the line, as a masking is, under its code: not a question
      // answered no, said as the user's cancel.
      expect(stderr).toContain(
        'refused (PRODUCTION_TARGET): ORG is a production org (its Organization record says ' +
          'IsSandbox false, edition Enterprise Edition): sandforge dataops writes to sandboxes and ' +
          'Developer Edition orgs only. Nothing was written; pnpm exec tsx ' +
          'packages/extension/cli/sandforge-dataops.ts verify, which only reads, runs against it.\n',
      );
      expect(`${stdout}${stderr}`).not.toContain('Operation cancelled by user');
      expect(`${stdout}${stderr}`).not.toContain('is taken for a');

      stdout = '';
      expect(
        await run('anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes', '--json'),
      ).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({
        tool: 'sandforge-dataops',
        command: 'restore',
        refused: { code: 'PRODUCTION_TARGET' },
      });
      expect(upsert).not.toHaveBeenCalled();
    });

    it('saves a rules file as a template once, and masks with it', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(3, 3);
      orgOf(rows);
      const file = join(store, 'rules.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'Emails only',
          rules: [{ fieldPattern: 'Contact.Email', ruleType: 'nullify' }],
        }),
      );

      await run('anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file, '--yes');
      expect(stdout).toContain('rules saved in the store as template "Emails only"');
      expect(rows.every((r) => r.Email === null && String(r.FirstName).startsWith('First'))).toBe(
        true,
      );

      stdout = '';
      await run('anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file, '--dry-run');
      expect(stdout).not.toContain('rules saved in the store');
      expect(stdout).toContain('template: Emails only (tpl-saved-');
    });

    it('saves nothing in a dry run of a rules file, and says the name a run would save it under', async () => {
      orgIs('Developer Edition');
      orgOf(contactsOf(3, 3));
      const file = join(store, 'rules.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'Emails only',
          rules: [{ fieldPattern: 'Contact.Email', ruleType: 'nullify' }],
        }),
      );

      await run('anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file, '--dry-run');

      expect(stdout).toContain(
        'a run saves these rules in the store as template "Emails only"; a dry run saves nothing',
      );
      expect(stdout).toContain('    fields: Email (nullify)');
      // The fields it leaves go back to the file: the template it holds is in no store.
      expect(stdout).toContain(
        `  to mask them too, add these rules to ${typedWord(file)} and run with --rules ${typedWord(file)}: a run ` +
          'saves them in the store as template "Emails only"',
      );
      expect(stdout).not.toContain('templates --export');
      expect(stdout).not.toContain('rules saved in the store');
      expect(
        new AnonymizationTemplateStore(fileConfigStore(join(store, 'snapshots.json'))).list(),
      ).toEqual([]);
    });

    it('keeps a saved template a dry run of other rules under its name would replace, and says so', async () => {
      orgIs('Developer Edition');
      orgOf(contactsOf(3, 3));
      const file = join(store, 'rules.json');
      const write = (ruleType: string) =>
        writeFileSync(
          file,
          JSON.stringify({
            name: 'Emails only',
            rules: [{ fieldPattern: 'Contact.Email', ruleType }],
          }),
        );
      write('nullify');
      await run('anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file, '--yes');
      const templates = () =>
        new AnonymizationTemplateStore(fileConfigStore(join(store, 'snapshots.json'))).list();
      const [saved] = templates();
      stdout = '';
      write('hash');

      await run('anonymize', '--org', 'ORG', '--object', 'Contact', '--rules', file, '--dry-run');

      expect(stdout).toContain(
        `a run replaces template "Emails only" (${String(saved?.id)}) in the store, its rules ` +
          'changed, and saves these; a dry run saves nothing',
      );
      expect(stdout).toContain('    fields: Email (hash)');
      expect(templates()).toEqual([saved]);
    });

    it('says in a dry run that a run of rules named as a template that ships, and not its own, would be refused: exit 1', async () => {
      orgIs('Developer Edition');
      const { update } = orgOf(contactsOf(3, 3));
      const file = join(store, 'rules.json');
      writeFileSync(
        file,
        JSON.stringify({
          name: 'GDPR Standard',
          rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
        }),
      );

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--rules',
        file,
        '--dry-run',
      );

      expect(code).toBe(1);
      expect(stderr).toContain('a run would be refused: a template named "GDPR Standard" ships');
      expect(update).not.toHaveBeenCalled();
      expect(
        new AnonymizationTemplateStore(fileConfigStore(join(store, 'snapshots.json'))).list(),
      ).toEqual([]);
    });

    it('says there is nothing to resume when no run stopped short', async () => {
      orgIs('Developer Edition');
      const { update } = orgOf(contactsOf(3, 3));

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Contact',
        '--template',
        'tpl-gdpr-standard',
        '--resume',
        '--yes',
      );

      expect(code).toBe(1);
      expect(stderr).toContain('There is nothing to resume');
      expect(update).not.toHaveBeenCalled();
    });

    it('plans in a dry run with no object the person accounts of an org that has them, under the CCPA template', async () => {
      orgIs('Developer Edition');
      const { update } = personAccountOrg();

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--template',
        'tpl-ccpa-california',
        '--dry-run',
      );

      expect(code).toBeUndefined();
      expect(update).not.toHaveBeenCalled();
      expect(stdout).toContain('objects: every object the template masks');
      expect(stdout).toContain('  Contact: 1 record(s) to mask');
      expect(stdout).toContain('  Lead: 1 record(s) to mask');
      // The person account alone: the business account holds none of it.
      expect(stdout).toContain('  Account: 1 record(s) to mask');
      expect(stdout).toMatch(/fields: [^\n]*PersonEmail \(hash\)/);
    });

    it('takes --object Account under a template whose contact rules mask person accounts', async () => {
      orgIs('Developer Edition');
      personAccountOrg();

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Account',
        '--template',
        'tpl-ccpa-california',
        '--dry-run',
      );

      expect(code).toBeUndefined();
      expect(stderr).not.toContain('has no rule for Account');
      expect(stdout).toContain('  Account: 2 record(s) to mask');
    });

    it('refuses --object Account when field-level security hides a field of the person accounts: the dry run and the run exit 1, nothing written', async () => {
      // Contact is not in the run, so no Contact.Birthdate stopped it: the
      // run masked the rest, exit 0, and left every birthdate in clear.
      orgIs('Developer Edition');
      const { update } = personAccountOrg(['Birthdate']);
      const line = [
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Account',
        '--template',
        'tpl-ccpa-california',
      ];

      expect(await run(...line, '--dry-run')).toBe(1);
      expect(stdout).toContain(missingFieldLine('Account', 'PersonBirthdate'));

      expect(await run(...line, '--yes')).toBe(1);
      expect(stderr).toMatch(
        /^refused \([A-Z_]+\): .*masks Account\.PersonBirthdate, which the org does not show/m,
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('refuses a template with no rule for the object, before anything is read', async () => {
      orgIs('Developer Edition');
      const { update } = orgOf([]);

      const code = await run(
        'anonymize',
        '--org',
        'ORG',
        '--object',
        'Case',
        '--template',
        'tpl-gdpr-standard',
        '--yes',
      );

      expect(code).toBe(1);
      expect(stderr).toContain('has no rule for Case');
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('what the org runs as it writes', () => {
    /** A flow of Contact after the save, on update: what a masking and a restore fire. */
    const notifyOwner = {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Notify_Owner',
          label: 'Notify Owner',
          timing: 'afterSave',
          startsOn: 'update',
          condition: 'read',
          permissions: [],
        },
      ],
      triggers: [],
    };
    const masking = [
      'anonymize',
      '--org',
      'ORG',
      '--object',
      'Contact',
      '--template',
      'tpl-gdpr-standard',
    ];

    it('says in a dry run what fires as a run updates the records, and that a real run would be refused for it: exit 1, nothing written', async () => {
      orgIs('Developer Edition');
      orgRuns.objects = [notifyOwner];
      const { update } = orgOf(contactsOf(3, 3));

      const code = await run(...masking, '--dry-run');

      expect(code).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(stdout).toContain(
        'masking automation: what ORG runs as the masking writes over the records',
      );
      expect(stdout).toContain('  Contact: as it is masked, after save: flow "Notify Owner"');
      expect(stdout).toContain(
        '  a real run would be refused (AUTOMATION_NOT_ACCEPTED): ORG runs automation as this ' +
          'masking writes over its records',
      );
    });

    it('refuses a run without --accept-automation before it asks or writes, and masks with it', async () => {
      orgIs('Developer Edition');
      orgRuns.objects = [notifyOwner];
      const rows = contactsOf(3, 3);
      const { update } = orgOf(rows);

      const refused = await run(...masking, '--yes');

      expect(refused).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(stderr).toContain(
        'Nothing was written. Add --accept-automation to mask all the same, or turn that ' +
          'automation off in ORG first.',
      );

      stdout = '';
      process.exitCode = undefined;
      const accepted = await run(...masking, '--yes', '--accept-automation');

      expect(accepted).toBeUndefined();
      expect(update).toHaveBeenCalledTimes(1);
      expect(stdout).toContain('Anonymization completed: 3 records processed.');
    });

    it('is refused for the session the org stopped taking, before what it could not be asked about', async () => {
      orgIs('Developer Edition');
      orgRuns.objects = [notifyOwner];
      const { update } = orgOf(contactsOf(3, 3));
      noteRefusedSession({ org: 'ORG', alias: 'ORG', renewal: sessionRenewedWords('ORG') });
      onTestFinished(forgetRefusedSessions);

      expect(await run(...masking, '--yes', '--json')).toBe(1);

      expect(update).not.toHaveBeenCalled();
      expect(JSON.parse(stdout)).toMatchObject({
        refused: { code: 'SESSION_REFUSED' },
        alsoRefused: [{ code: 'AUTOMATION_NOT_ACCEPTED' }],
      });
      expect(stderr).toMatch(
        /refused \(SESSION_REFUSED\): ORG stopped taking [^\n]*\nrefused \(AUTOMATION_NOT_ACCEPTED\): /,
      );
    });

    it('names no --mute-automation in its refusal to the reader of an environment, whose mask resources never mute', async () => {
      // Relayed by sandforge-env, the refusal said "With --mute-automation,
      // the masking assigns …", a flag the environment does not take.
      orgIs('Developer Edition');
      orgRuns.objects = [
        {
          ...notifyOwner,
          flows: [{ ...notifyOwner.flows[0], permissions: [{ name: 'Skip_Flows', bypass: true }] }],
        },
      ];
      orgRuns.bypassGrants = [
        {
          permission: 'Skip_Flows',
          permissionSets: [{ name: 'Flow_Bypass', label: 'Flow Bypass', grants: 1 }],
        },
      ];
      const { update } = orgOf(contactsOf(3, 3));

      expect(await run(...masking, '--yes')).toBe(1);
      expect(stderr).toContain('With --mute-automation, the masking assigns Flow_Bypass');

      stderr = '';
      process.exitCode = undefined;
      vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
      try {
        expect(await run(...masking, '--yes')).toBe(1);
      } finally {
        vi.unstubAllEnvs();
      }

      expect(stderr).toContain('Add --accept-automation to mask all the same');
      expect(stderr).not.toContain('--mute-automation');
      expect(update).not.toHaveBeenCalled();
    });

    it('refuses a --restore whose update flow fires as it puts the values back, without --accept-automation', async () => {
      orgIs('Developer Edition');
      const rows = contactsOf(2, 2);
      const { upsert } = orgOf(rows);
      await run(...masking, '--yes');
      const snapshotId = /snapshot (\S+): 2 record\(s\)/.exec(stdout)?.[1];
      expect(snapshotId).toBeDefined();
      orgRuns.objects = [notifyOwner];
      process.exitCode = undefined;
      stdout = '';

      const refused = await run('anonymize', '--org', 'ORG', '--restore', snapshotId!, '--yes');

      expect(refused).toBe(1);
      expect(upsert).not.toHaveBeenCalled();
      expect(stdout).toContain(
        "restore automation: what ORG runs as the restore puts the backup's values back",
      );
      expect(stderr).toContain('Add --accept-automation to restore all the same');

      process.exitCode = undefined;
      const accepted = await run(
        'anonymize',
        '--org',
        'ORG',
        '--restore',
        snapshotId!,
        '--yes',
        '--accept-automation',
      );
      expect(accepted).toBeUndefined();
      expect(upsert).toHaveBeenCalledTimes(1);
    });
  });

  describe('in a sandbox the editor marks Staging, past the 10,000 records the panel asks from', () => {
    const line = ['anonymize', '--org', 'ORG', '--object', 'Contact', '--max-records', '20000'];
    const masking = [...line, '--template', 'tpl-gdpr-standard'];

    beforeEach(async () => {
      orgIs('Unlimited Edition', true);
      await keepStagingMark('00D000000000001AAA', true);
    });
    afterEach(() => keepStagingMark('00D000000000001AAA', false));

    it('refuses a masking with --yes without --accept-staging, exit 1, nothing written, and its dry run says so', async () => {
      const { update } = orgOf(contactsOf(10_001, 10_001));

      expect(await run(...masking, '--yes', '--json')).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({
        refused: {
          code: 'STAGING_UNCONFIRMED',
          message:
            'ORG is a sandbox marked Staging, which may hold real data. SandForge asks before a ' +
            'masking writes over more than 10,000 records there. Masking refused; give ' +
            '--accept-staging to mask them all the same. No record was written.',
        },
      });
      expect(update).not.toHaveBeenCalled();

      stdout = '';
      process.exitCode = undefined;
      expect(await run(...masking, '--dry-run')).toBe(1);
      expect(stdout).toContain('would be refused (STAGING_UNCONFIRMED): ORG is a sandbox');
      process.exitCode = undefined;
      expect(await run(...masking, '--dry-run', '--accept-staging')).toBeUndefined();
      expect(update).not.toHaveBeenCalled();
    });

    it('lets a masking of 10,000 records through without a word, as the panel does', async () => {
      orgOf(contactsOf(10_000, 10_000));

      expect(await run(...masking, '--dry-run')).toBeUndefined();
      expect(stdout).not.toContain('STAGING');
    });

    it('says why in the question a terminal answers', async () => {
      orgOf(contactsOf(10_001, 10_001));

      expect(await run(...masking)).toBe(2);
      expect(stderr).toContain(
        'ORG is a sandbox marked Staging, which may hold real data. Mask 10001 record(s) of Contact',
      );
    });
  });

  describe('what it prints', () => {
    it('gives a failed run its snapshot and the line that restores it', () => {
      const lines = resultLines(
        {
          message:
            'QUERY_TIMEOUT — 200 masked before it stopped; 300 still hold their original values (Contact 300).',
          objects: [
            { objectApiName: 'Contact', total: 500, processed: 200, failed: 0, notMasked: 300 },
          ],
          snapshot: { operationId: 'op-snapshot', totalRecords: 500 },
        },
        (id) => `restore ${id}`,
      );
      expect(lines).toEqual([
        'QUERY_TIMEOUT — 200 masked before it stopped; 300 still hold their original values (Contact 300).',
        '  Contact                      counted 500  masked 200  refused 0  still original 300',
        'snapshot op-snapshot: 500 record(s) as they were before the run. To put their values back:',
        '  restore op-snapshot',
      ]);
    });

    it('gives no line that restores a run the org refused whole, which wrote nothing', () => {
      const refused = {
        message: 'Anonymization failure: 0 masked, 5 rejected by the org',
        objects: [{ objectApiName: 'Contact', total: 5, processed: 0, failed: 5, notMasked: 5 }],
        wroteNothing: true,
      };
      const restore = (id: string): string => `restore ${id}`;
      const kept = { operationId: 'op-snapshot', totalRecords: 5 };
      expect(resultLines({ ...refused, snapshot: kept }, restore).at(-1)).toBe(
        'snapshot op-snapshot: 5 record(s) as they were before the run, and as they still are: ' +
          'it wrote none of them.',
      );
      const slice = { index: 1, objectApiName: 'Contact', snapshotId: 'set-1-s1', state: 'masked' };
      const slices = {
        setId: 'set-1',
        state: 'open',
        size: 200,
        requestsSpent: 3,
        lateRecords: 0,
        objects: [
          { objectApiName: 'Contact', slices: [{ ...slice, rows: 5, masked: 0, refused: 5 }] },
        ],
      };
      expect(resultLines({ ...refused, slices }, restore).join(' ')).not.toContain('restore set-1');
      expect(resultLines({ ...refused, wroteNothing: undefined, slices }, restore)).toContain(
        '  restore set-1',
      );
    });

    it('names in a dry run a field the org lacks, and a run a resume would carry on', () => {
      const lines = dryRunLines(
        {
          id: 't',
          name: 'T',
          rules: [
            { fieldPattern: 'Contact.Email', ruleType: 'hash' },
            { fieldPattern: 'Contact.Nickname__c', ruleType: 'fake' },
          ],
        },
        {
          objects: [{ objectApiName: 'Contact', count: 2 }],
          checkpoint: { id: 'cp', savedAt: '2026-10-01T10:00:00.000Z' },
        },
        {
          objects: [{ objectApiName: 'Contact', fields: ['Email'], rows: [] }],
          fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Nickname__c' }],
        },
      );
      expect(lines).toContain('    fields: Email (hash)');
      expect(lines).toContain(
        '    Contact.Nickname__c: the org has no such field, or field-level security hides it ' +
          'from this user — a run is refused and masks nothing (give the user read and edit ' +
          'access to it, or take it out of the template)',
      );
      expect(lines.at(-1)).toBe(
        '  a run of this template, object and filter stopped at 2026-10-01T10:00:00.000Z: ' +
          '--resume masks only what it left',
      );
    });

    it('says a run stopped at a time only when it is known, in a dry run and in the question of a resume', () => {
      // Killed, it left no time but the one it began at.
      const killed = { id: 'run-1', savedAt: '2026-12-12T10:00:00.000Z', rebuilt: true };
      const coverageOf = (checkpoint: object) => ({ objects: [], checkpoint });
      const template = { id: 't', name: 'T', rules: [] };
      expect(dryRunLines(template, coverageOf(killed), { objects: [] }).at(-1)).toBe(
        '  a run of this template, object and filter stopped after 2026-12-12T10:00:00.000Z: ' +
          '--resume masks only what it left',
      );

      const asked = (checkpoint: object): string =>
        maskingQuestion(
          { mode: 'resume', org: 'ORG', slices: false },
          'T',
          'Contact',
          { type: 'dataops:anonymize:coverage:response', payload: coverageOf(checkpoint) },
          false,
        );
      expect(asked(killed)).toBe(
        'Resume the masking of Contact in ORG that stopped after 2026-12-12T10:00:00.000Z? What ' +
          'it left is written over; the snapshot the first run took holds their values.',
      );
      expect(asked({ ...killed, rebuilt: undefined })).toContain(
        'that stopped at 2026-12-12T10:00:00.000Z?',
      );
    });

    /** What a resume that masks a record says of those someone changed since. */
    const CHANGED_KEPT =
      '  of a record someone changed since the snapshot read it, the values it holds are kept with ' +
      'the snapshot before they are masked, and --restore puts those back';

    it('says in a resume’s dry run what it reads back, tries again and masks, object by object', () => {
      const lines = resumeDryRunLines({
        id: 'run-1',
        savedAt: '2026-12-12T10:00:00.000Z',
        objects: [
          { objectApiName: 'Contact', done: false, toReadBack: 200, toRetry: 0, toRead: 200 },
          { objectApiName: 'Lead', done: true, toReadBack: 0, toRetry: 3 },
          { objectApiName: 'Account', done: false, toReadBack: 0, toRetry: 0, toRead: null },
          { objectApiName: 'Case', done: true, toReadBack: 0, toRetry: 0 },
          { objectApiName: 'Asset', done: true, toReadBack: 0, toRetry: 0, putBack: 12 },
        ],
      });
      expect(lines).toEqual([
        'a resume carries on run run-1, which stopped at 2026-12-12T10:00:00.000Z:',
        '  Contact: reads back by Id the 200 record(s) of the call it stopped during, whose ' +
          'answer never came: those holding what the call sent are not written again, the ' +
          'others are masked; masks the 200 record(s) past where it stopped',
        '  Lead: tries again the 3 record(s) the org refused',
        '  Account: masks the records past where it stopped, which the org did not count',
        '  Case: read to its end, nothing left',
        '  Asset: masks again the 12 record(s) put back since',
        CHANGED_KEPT,
        'a dry run writes nothing',
      ]);
    });

    it('says in a resume’s dry run how many of the records the org refused it would refuse again', () => {
      const lines = resumeDryRunLines({
        id: 'run-1',
        savedAt: '2026-12-12T10:00:00.000Z',
        objects: [
          { objectApiName: 'Lead', done: true, toReadBack: 0, toRetry: 3, refusedToStay: 2 },
        ],
      });
      expect(lines[1]).toBe(
        '  Lead: tries again the 3 record(s) the org refused, 2 of them for a reason it would ' +
          'refuse them for again: change in the org what refuses them first',
      );
    });

    it('offers no resume of records masked in part, and says of those the org would refuse again what comes first', () => {
      const contact = { objectApiName: 'Contact', total: 5, processed: 3, failed: 2, notMasked: 2 };
      const again = 'the same line with --resume, in place of the snapshot it does not take again.';

      expect(resumeOfferLines(0, [contact])).toEqual([]);
      expect(resumeOfferLines(0, [contact], true)).toEqual([
        `A resume deletes what this run left of the history and the feed: ${again}`,
      ]);
      expect(resumeOfferLines(2, [contact])).toEqual([
        `A resume masks only what this run left: ${again}`,
      ]);
      expect(resumeOfferLines(2, [{ ...contact, failedToStay: 1 }])).toEqual([
        `A resume masks only what this run left: ${again}`,
      ]);
      expect(resumeOfferLines(2, [{ ...contact, failedToStay: 2 }])).toEqual([
        `Once the org takes what it refused: ${again}`,
      ]);
      expect(resumeOfferLines(2, [{ ...contact, failed: 0, keepAValue: 2 }])).toEqual([]);
      expect(resumeOfferLines(3, [{ ...contact, failedToStay: 2, keepAValue: 1 }])).toEqual([
        `Once the org takes what it refused: ${again}`,
      ]);
      const notAllowed = { records: 2, codes: ['INVALID_OPERATION'], ids: ['a', 'b'] };
      expect(resumeOfferLines(2, [{ ...contact, notAllowed }])).toEqual([]);
      expect(
        resultLines({ message: 'said', objects: [{ ...contact, notAllowed }] }, (id) => id)[1],
      ).toContain('still original 2, 2 of them refused under INVALID_OPERATION');
      // A copy of an event is Salesforce's to write: a resume masks none.
      expect(resumeOfferLines(2, [{ ...contact, failed: 0, copiesLeft: 2 }])).toEqual([]);
    });

    it('says per object how many of the records not masked are copies of events', () => {
      const event = { objectApiName: 'Event', total: 5, processed: 3, failed: 0 };
      const lines = resultLines(
        {
          message: 'said',
          objects: [{ ...event, notMasked: 2, nothingToMask: 1, copies: 3, copiesLeft: 2 }],
        },
        (id) => id,
      );
      expect(lines[1]).toBe(
        '  Event                        counted 5  masked 2  refused 0  still original 2, 2 of ' +
          "them copies in invitees' calendars  nothing to mask 1  copies left to Salesforce 3",
      );
    });

    it('says per object how many of the records left have a text redacted', () => {
      const contact = { objectApiName: 'Contact', total: 3, processed: 2, failed: 1, notMasked: 1 };
      const half = { ...contact, textsAlone: { records: 1, ids: ['003000000000001AAA'] } };
      expect(resultLines({ message: 'said', objects: [half] }, String)[1]).toMatch(
        / refused 1 {2}still original 1, 1 of them with a text redacted$/,
      );
    });

    it('says per object how many records are masked in part, and which fields they keep', () => {
      const fields = [
        { field: 'Email', records: 1 },
        { field: 'LastName', records: 1 },
      ];
      const lines = resultLines(
        {
          message: 'said',
          maskedInPart: [{ objectApiName: 'Contact', records: 1, fields }],
          objects: [
            {
              objectApiName: 'Contact',
              total: 3,
              processed: 2,
              failed: 0,
              notMasked: 1,
              keepAValue: 1,
            },
          ],
        },
        (id) => id,
      );
      expect(lines[1]).toBe(
        '  Contact                      counted 3  masked 2  masked in part 1 (Email and ' +
          'LastName kept)  refused 0  still original 0',
      );
    });

    it('says per object how many of the refused records may be masked all the same', () => {
      const contact = { objectApiName: 'Contact', total: 3, processed: 2, failed: 1, notMasked: 1 };
      const [, line] = resultLines(
        { message: 'said', objects: [{ ...contact, mayBeMasked: 1 }] },
        (id) => id,
      );
      expect(line).toBe(
        '  Contact                      counted 3  masked 2  refused 1  still original 1, 1 of ' +
          'them masked or not',
      );
    });

    it('says per object how many of them someone changed meanwhile, the org refusing none', () => {
      const contact = { objectApiName: 'Contact', total: 5, processed: 2, failed: 3, notMasked: 3 };
      const [, line] = resultLines(
        { message: 'said', objects: [{ ...contact, changedMeanwhile: 2 }] },
        (id) => id,
      );
      expect(line).toBe(
        '  Contact                      counted 5  masked 2  refused 1  still original 3, 2 of ' +
          'them changed meanwhile',
      );
    });

    it('says in a resume’s dry run that where the run stopped was made again', () => {
      const lines = resumeDryRunLines({
        id: 'run-1',
        savedAt: '2026-12-12T10:00:00.000Z',
        rebuilt: true,
        objects: [
          { objectApiName: 'Contact', done: false, toReadBack: 0, toRetry: 0, toRead: 600 },
        ],
      });
      expect(lines).toEqual([
        'a resume carries on run run-1, which stopped after 2026-12-12T10:00:00.000Z:',
        '  what the run kept does not say whole where it stopped: made again from what this ' +
          'machine still holds of it, and records it may have masked past there are masked again',
        '  Contact: masks the 600 record(s) past where it stopped',
        CHANGED_KEPT,
        'a dry run writes nothing',
      ]);
    });

    it('says in a resume’s dry run the records the run masked in part, which it leaves and names', () => {
      const lines = resumeDryRunLines({
        id: 'run-1',
        savedAt: '2026-12-12T10:00:00.000Z',
        objects: [
          {
            objectApiName: 'Contact',
            done: false,
            toReadBack: 0,
            toRetry: 0,
            toRead: 400,
            keepAValue: 1,
          },
          { objectApiName: 'Lead', done: true, toReadBack: 0, toRetry: 0, keepAValue: 2 },
          { objectApiName: 'Event', done: true, toReadBack: 0, toRetry: 0, copiesLeft: 3 },
        ],
      });
      expect(lines.slice(1, 4)).toEqual([
        '  Contact: masks the 400 record(s) past where it stopped; leaves the 1 record(s) it ' +
          'masked in part as they are, and ends saying which',
        '  Lead: leaves the 2 record(s) it masked in part as they are, and ends saying which',
        "  Event: leaves the 3 copies of events in invitees' calendars it could not tell masked, " +
          'which Salesforce writes, and ends saying which',
      ]);
    });

    it('says in a resume’s dry run how many of the rows it reads back hold what the call sent, as the org answered', () => {
      const lines = resumeDryRunLines({
        id: 'run-1',
        savedAt: '2026-12-12T10:00:00.000Z',
        objects: [
          { objectApiName: 'Contact', done: true, toReadBack: 200, alreadyMasked: 200, toRetry: 0 },
          { objectApiName: 'Lead', done: true, toReadBack: 200, alreadyMasked: 150, toRetry: 0 },
          { objectApiName: 'Account', done: true, toReadBack: 200, alreadyMasked: 0, toRetry: 0 },
          { objectApiName: 'Case', done: true, toReadBack: 200, alreadyMasked: null, toRetry: 0 },
        ],
      });
      expect(lines.slice(1, 5)).toEqual([
        '  Contact: reads back by Id the 200 record(s) of the call it stopped during, whose ' +
          'answer never came: 200 of them hold what the call sent, and are not written again',
        '  Lead: reads back by Id the 200 record(s) of the call it stopped during, whose answer ' +
          'never came: 150 of them hold what the call sent, and are not written again; the ' +
          'other 50 are masked',
        '  Account: reads back by Id the 200 record(s) of the call it stopped during, whose ' +
          'answer never came: none of them holds what the call sent, and they are masked',
        '  Case: reads back by Id the 200 record(s) of the call it stopped during, whose answer ' +
          'never came (the org did not read them for this dry run): those holding what the call ' +
          'sent are not written again, the others are masked',
      ]);
    });

    it('says to run the same line again when the records a snapshot does not hold are too many for one', () => {
      const object = { objectApiName: 'Contact', total: 0, processed: 0, failed: 0, notMasked: 51 };
      const ids = Array.from({ length: 51 }, (_, i) => `003${String(i).padStart(12, '0')}AAA`);

      const lines = notInSnapshotLines(
        ['anonymize', '--org', 'ORG', '--resume'],
        [{ ...object, notInSnapshot: 51, notInSnapshotIds: ids }, object],
      );

      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('the 51 Contact record(s)');
      expect(lines[0]).toContain('the same line again, without --resume');
    });

    it('says per object how many of the rows a resume read back already held what the call had sent', () => {
      const lines = resultLines(
        {
          message: 'Anonymization completed: 400 records processed.',
          objects: [
            {
              objectApiName: 'Contact',
              total: 400,
              processed: 400,
              failed: 0,
              notMasked: 0,
              alreadyMasked: 200,
            },
            {
              objectApiName: 'Lead',
              total: 5,
              processed: 5,
              nothingToMask: 1,
              failed: 0,
              notMasked: 0,
            },
            {
              objectApiName: 'Case',
              total: 3,
              processed: 2,
              failed: 0,
              notMasked: 0,
              leftSince: 1,
              changedSince: 2,
              changedUnsure: 1,
            },
          ],
        },
        (id) => `restore ${id}`,
      );
      expect(lines.slice(1)).toEqual([
        '  Contact                      counted 400  masked 400  refused 0  still original 0  ' +
          'already held 200',
        '  Lead                         counted 5  masked 4  refused 0  still original 0  ' +
          'nothing to mask 1',
        '  Case                         counted 3  masked 2  refused 0  still original 0  ' +
          'gone or out of the filter since the snapshot 1  changed since the snapshot 2  ' +
          'changed since, by no one known 1',
      ]);
    });

    it('counts apart, per object, the records that held nothing to mask: they are not masked', () => {
      const [, line] = resultLines(
        {
          message: 'Anonymization completed: 143 records processed.',
          objects: [
            {
              objectApiName: 'Contact',
              total: 120,
              processed: 143,
              failed: 0,
              notMasked: 0,
              nothingToMask: 23,
            },
          ],
        },
        (id) => `restore ${id}`,
      );
      expect(line).toBe(
        '  Contact                      counted 120  masked 120  refused 0  still original 0  ' +
          'nothing to mask 23',
      );
    });

    it('says in a dry run how many of the tasks it would mask the org archived', () => {
      const ofTasks = (archived?: number | null): string[] =>
        dryRunLines(
          { id: 't', name: 'T', rules: [{ fieldPattern: 'Task.Description', ruleType: 'redact' }] },
          { objects: [{ objectApiName: 'Task', count: 30, archived }] },
          { objects: [{ objectApiName: 'Task', fields: ['Description'], rows: [] }] },
        );
      expect(ofTasks(12)).toContain(
        '  Task: 30 record(s) to mask, 12 of them archived by the org, which a run masks too',
      );
      expect(ofTasks(null)).toContain(
        '  Task: 30 record(s) to mask, those the org archived among them, which it would not count',
      );
      expect(ofTasks(0)).toContain('  Task: 30 record(s) to mask');
      expect(ofTasks()).toContain('  Task: 30 record(s) to mask');
    });

    it('says in a dry run an object of which a run could mask no field', () => {
      const lines = dryRunLines(
        { id: 't', name: 'T', rules: [{ fieldPattern: 'Lead.Email', ruleType: 'hash' }] },
        { objects: [{ objectApiName: 'Lead', count: 2 }] },
        {
          objects: [{ objectApiName: 'Lead', fields: [], notCovered: true, rows: [] }],
          fieldsNotFound: [{ objectApiName: 'Lead', fieldApiName: 'Email' }],
        },
      );
      expect(lines).toContain(
        '    no field of it can be masked: a run is refused and masks nothing',
      );
    });

    it('tells a dry run whose run would be refused from one that would go', () => {
      expect(previewRefusals({ objects: [{}], fieldsNotFound: [] })).toEqual([]);
      expect(previewRefusals({})).toEqual([]);
      expect(
        previewRefusals({
          objects: [{}],
          fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Nickname__c' }],
        }),
      ).toHaveLength(1);
      expect(previewRefusals({ objects: [{ notCovered: true }], fieldsNotFound: [] })).toHaveLength(
        1,
      );
    });

    it('says past a million records that --slices masks the object, where it sent the user to cut it by hand', () => {
      const coverage = {
        objects: [
          {
            objectApiName: 'Contact',
            count: 1_250_000,
            slicePlan: { objectApiName: 'Contact', size: 1_000_000, slices: 2 },
          },
          { objectApiName: 'Lead', count: 40 },
          { objectApiName: 'Case', count: null },
        ],
      };
      expect(sliceRefusals(coverage, false)).toEqual([
        {
          code: 'SNAPSHOT_NOT_TAKEN',
          message:
            'Contact holds 1250000 record(s), more than the 1000000 a snapshot holds of one ' +
            'object: --slices masks it in 2 slices, each backed up just before it is masked (the ' +
            'same line with --slices shows their plan), or narrow the run with --where',
        },
      ]);
      // Asked in slices, the object is planned, not refused.
      expect(sliceRefusals(coverage, true)).toEqual([]);
      expect(
        sliceRefusals({ objects: [{ objectApiName: 'Contact', count: 50_000 }] }, false),
      ).toEqual([]);
    });

    it('gives each thing a dry run’s preview found under the code its run is refused with', () => {
      const refusals = previewRefusals(
        {
          objects: [
            { objectApiName: 'Contact', writeDenied: { deniedFields: ['Birthdate'] } },
            { objectApiName: 'Case', writeDenied: { deniedFields: [] } },
            { objectApiName: 'Lead', notCovered: true },
            { objectApiName: 'Asset', error: 'INVALID_TYPE' },
          ],
          fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Fax__c' }],
        },
        { objects: [{ objectApiName: 'Account', count: null }] },
      );

      expect(refusals.map(({ code, message }) => [code, message.split(':')[0]])).toEqual([
        ['COUNT_FAILED', 'Account'],
        ['MASKING_FIELDS_UNSEEN', 'Contact.Fax__c'],
        ['CRUD_FLS_DENIED', 'Contact.Birthdate'],
        ['CRUD_FLS_DENIED', 'Case'],
        ['MASKING_MASKS_NOTHING', 'Lead'],
        ['SNAPSHOT_NOT_TAKEN', 'Asset'],
      ]);
      expect(previewRefusals({ objects: [{ objectApiName: 'Contact' }] })).toEqual([]);
    });

    it('tells a dry run whose run is refused what the user may not edit', () => {
      expect(
        previewRefusals({
          objects: [{ writeDenied: { deniedFields: ['Birthdate'] } }],
          fieldsNotFound: [],
        }),
      ).toHaveLength(1);
      expect(notWritableLine('Contact', 'Birthdate')).toBe(
        'Contact.Birthdate: this user may read it and not edit it — a run is refused ' +
          '(CRUD_FLS_DENIED) and masks nothing (give the user edit access to it, or take it out ' +
          'of the template)',
      );
      expect(notWritableLine('Lead')).toBe(
        'Lead: this user may not edit its records — a run is refused (CRUD_FLS_DENIED) and ' +
          'masks nothing (give the user edit access to the object)',
      );
      const lines = dryRunLines(
        { id: 't', name: 'T', rules: [{ fieldPattern: 'Contact.Birthdate', ruleType: 'nullify' }] },
        { objects: [{ objectApiName: 'Contact', count: 2 }] },
        {
          objects: [
            {
              objectApiName: 'Contact',
              fields: ['Birthdate'],
              writeDenied: { deniedFields: ['Birthdate'] },
              rows: [],
            },
          ],
          fieldsNotFound: [],
        },
      );
      expect(lines).toContain(`    ${notWritableLine('Contact', 'Birthdate')}`);
    });

    it('says before the run that a fixed value cannot go into a unique field, with the method that does', () => {
      const lines = dryRunLines(
        { id: 't', name: 'T', rules: [{ fieldPattern: 'Contact.Badge__c', ruleType: 'constant' }] },
        {
          objects: [
            {
              objectApiName: 'Contact',
              count: 200,
              otherValues: [
                { field: 'Badge__c', method: 'constant', by: 'repeats', methods: ['nullify'] },
              ],
            },
          ],
        },
        {
          objects: [{ objectApiName: 'Contact', fields: ['Badge__c'], rows: [] }],
          fieldsNotFound: [],
        },
      );
      expect(lines).toContain(
        '    Contact.Badge__c: Constant writes one value for several records, and the org takes ' +
          'each value once, so a run gives the others a made-up value there. Give the field ' +
          'Nullify in a template.',
      );
    });

    it('tells a dry run whose run stops at an object the org would not read or count', () => {
      const counted = { objects: [{ objectApiName: 'Lead', count: 2 }] };
      expect(previewRefusals({ objects: [{ error: 'INVALID_TYPE' }] }, counted)).toHaveLength(1);
      expect(
        previewRefusals(
          { objects: [{}], fieldsNotFound: [] },
          { objects: [{ objectApiName: 'Lead', count: null }] },
        ),
      ).toHaveLength(1);
      expect(previewRefusals({ objects: [{}], fieldsNotFound: [] }, counted)).toEqual([]);
    });

    it("says in a dry run how a person account's fields the template does not name are masked", () => {
      const lines = dryRunLines(
        {
          id: 't',
          name: 'T',
          rules: [
            { fieldPattern: 'Account.Phone', ruleType: 'mask' },
            { fieldPattern: 'Contact.Email', ruleType: 'hash' },
          ],
        },
        { objects: [{ objectApiName: 'Account', count: 1 }] },
        {
          objects: [
            {
              objectApiName: 'Account',
              fields: ['Phone', 'PersonEmail', 'PersonBirthdate'],
              methods: { Phone: 'mask', PersonEmail: 'hash', PersonBirthdate: 'nullify' },
              rows: [],
            },
          ],
        },
      );
      expect(lines).toContain(
        '    fields: Phone (mask), PersonEmail (hash), PersonBirthdate (nullify)',
      );
    });
  });
});

describe('automaticPlanLines', () => {
  it('says the rules drawn from the org, the default objects, and what is not masked', () => {
    const lines = automaticPlanLines({
      objects: ['Contact', 'Lead'],
      defaultObjects: true,
      rules: [
        { fieldPattern: 'Contact.LastName', ruleType: 'fake' },
        { fieldPattern: 'Contact.Description', ruleType: 'redact' },
      ],
      hidden: [{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }],
      unwritable: [{ objectApiName: 'Lead', fieldApiName: 'Full_Name__c' }],
      unread: [{ objectApiName: 'Case', message: 'not supported' }],
      classificationRefused: [{ objectApiName: 'Lead', message: 'insufficient access' }],
      toolingRequests: 2,
    });
    expect(lines[0]).toContain('2 rule(s) drawn from the org on Contact, Lead');
    // Named, each with its method, before the question that overwrites them.
    expect(lines).toContain('    Contact: LastName (fake), Description (redact)');
    expect(lines[0]).toContain('--object');
    expect(lines.join('\n')).toContain('not read, so not masked');
    expect(lines.join('\n')).toContain('hidden from this user, not masked: Contact.Secret__c');
    expect(lines.join('\n')).toContain('no run may write them: Lead.Full_Name__c');
    expect(lines.join('\n')).toContain('Case not read: not supported');
    expect(automaticPlanLines(undefined)).toEqual([]);
  });

  it('says a first or a last name hidden from the user, what stays of it and the way out, and the checkboxes it leaves', () => {
    const base = {
      objects: ['Contact'],
      defaultObjects: false,
      rules: [{ fieldPattern: 'Contact.LastName', ruleType: 'fake' }],
      hidden: [],
      unwritable: [],
      unread: [],
      classificationRefused: [],
      toolingRequests: 1,
    };
    const lines = automaticPlanLines({
      ...base,
      hiddenNames: [{ objectApiName: 'Contact', fieldApiName: 'FirstName' }],
    });

    expect(lines).toContain(
      '    names of people hidden from this user: Contact.FirstName: not masked, and a text may ' +
        'still say them. Give the user Read and Edit access to them (field-level security, in a ' +
        'permission set) to have them masked, and looked for in the texts',
    );
    expect(automaticPlanLines(base).join('\n')).not.toContain('names of people hidden');

    // And what a person chose, which a masking that unticks the other checkboxes leaves.
    expect(
      automaticPlanLines({
        ...base,
        optOuts: [
          { objectApiName: 'Contact', fieldApiName: 'Refus_Contact__c' },
          { objectApiName: 'Lead', fieldApiName: 'Religion_Opt_Out__c' },
        ],
      }),
    ).toContain(
      '    left as they are: Contact.Refus_Contact__c, Lead.Religion_Opt_Out__c, which say what ' +
        'the person chose (an opt-out, a refusal or a consent): unticked, the record would say ' +
        'they chose otherwise',
    );
    expect(automaticPlanLines(base).join('\n')).not.toContain('left as');

    // And the objects whose Name it replaces as a person's, by their other fields.
    expect(automaticPlanLines({ ...base, personObjects: ['Patient__c'] })).toContain(
      "    replaced as a person's name: Patient__c.Name, since the object has a first or last " +
        'name, a birthdate or a personal email or phone, so its records are treated as people; a ' +
        'number typed there is replaced too',
    );

    // And the texts a write finds records by, whatever they hold.
    expect(
      automaticPlanLines({
        ...base,
        keysLeft: [{ objectApiName: 'Contact', fieldApiName: 'Legacy_Key__c' }],
      }),
    ).toContain(
      '    left as they are, whatever they hold: Contact.Legacy_Key__c: a write finds records ' +
        'by an External ID or a unique field. A verification looks there too, and says what it ' +
        'finds left. To have one emptied, or made up where the org requires a value, classify it ' +
        'as personal in Setup (Compliance Categorization) and run again: a later upsert on it no ' +
        'longer finds the record',
    );
    expect(
      automaticPlanLines({
        ...base,
        encryptedLeft: [{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }],
      }),
    ).toContain(
      '    encrypted, shown masked to this user, left as they are: Contact.Secret__c: give the ' +
        'user View Encrypted Data to have them read',
    );
  });

  it('says an object the org classifies with no rule masked in nothing, and why, never masked beside the others', () => {
    const base = {
      objects: ['Contact', 'W64_Gate__c'],
      defaultObjects: true,
      rules: [{ fieldPattern: 'Contact.LastName', ruleType: 'fake' }],
      hidden: [{ objectApiName: 'W64_Gate__c', fieldApiName: 'W64_Secret__c' }],
      unwritable: [],
      unread: [],
      classificationRefused: [],
      toolingRequests: 3,
    };
    const said = automaticPlanLines({
      ...base,
      classifiedObjectsUnmasked: [{ objectApiName: 'W64_Gate__c', reason: 'hidden' }],
    }).join('\n');

    expect(said).not.toContain('masked beside the others');
    expect(said).toContain(
      'classified by the org, nothing it can mask: W64_Gate__c: its classified fields are hidden ' +
        'from you; give the connected user Read and Edit access to them (field-level security, ' +
        'in a permission set)',
    );
  });

  it('says which objects come from the org classifying a field of them, and a search it could not make', () => {
    const base = {
      objects: ['Contact', 'Patient__c'],
      defaultObjects: true,
      rules: [],
      hidden: [],
      unwritable: [],
      unread: [],
      classificationRefused: [],
      toolingRequests: 3,
    };
    const found = automaticPlanLines({ ...base, classifiedObjects: ['Patient__c'] }).join('\n');
    expect(found).toContain('classified by the org, masked beside the others: Patient__c');
    expect(found).toContain('and those the org classifies a field of');
    const refused = automaticPlanLines({ ...base, classifiedObjectsUnread: 'INVALID_FIELD' });
    expect(refused.join('\n')).toContain(
      'the objects the org classifies a field of could not be searched (INVALID_FIELD): these ' +
        'rules are of the objects the other templates mask, the tasks and the events alone',
    );
  });

  it('names the other objects of the org that hold personal fields, and the line that masks one', () => {
    const plan = {
      objects: ['Contact', 'Task', 'Event'],
      defaultObjects: true,
      rules: [],
      hidden: [],
      unwritable: [],
      unread: [],
      classificationRefused: [],
      toolingRequests: 0,
      otherObjects: [
        { objectApiName: 'EmailMessage', records: 2140, neverChanged: true as const },
        { objectApiName: 'Invoice__c', records: 1204 },
      ],
      otherObjectsNotRead: 7,
    };
    const lines = automaticPlanLines(plan);
    expect(lines[0]).toContain('the tasks and the events');
    const said = lines.join('\n');
    expect(said).toContain('EmailMessage (2140), Invoice__c (1204), and 7 other(s)');
    expect(said).toContain('--object <ApiName> --anonymize-everything');
    expect(said).toContain('sandforge empty --target <alias> --objects EmailMessage');
    // The emails tied to those masked are said beside it: once.
    const beside = automaticPlanLines(plan, [
      { objectApiName: 'EmailMessage', records: 2000, neverChanged: true },
    ]).join('\n');
    expect(beside).toContain('Invoice__c (1204)');
    expect(beside).not.toContain('EmailMessage');
  });
});
