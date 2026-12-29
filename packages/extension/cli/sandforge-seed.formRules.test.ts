import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
const muteLifts = vi.hoisted(() => ({ rules: [] as string[] }));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));
vi.mock('../src/modules/forge/AutomationMuteLease.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/AutomationMuteLease.js')>()),
  // What a run's mute lifts beside what it silences, as its plan names it.
  muteForRun: vi.fn(async () => ({
    muted: {
      state: 'planned',
      assigned: ['Skip_Rules_Set'],
      held: [],
      permissions: ['Skip_Rules'],
      silenced: [],
      stillRan: [],
    },
    plan: {
      assign: [],
      silenced: [],
      stillRuns: [],
      alsoLifts: muteLifts.rules.map((name) => ({
        objectApiName: 'Contact',
        kind: 'validationRule',
        name,
        permission: 'Skip_Rules',
        permissionSet: 'Skip_Rules_Set',
      })),
    },
  })),
}));

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeConn } from './sfSession.js';
import { main } from './sandforge-seed.js';

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

const CONTACT = {
  name: 'Contact',
  createable: true,
  recordTypeInfos: [],
  fields: [
    field('Id', 'id', { createable: false, nillable: false, length: 18 }),
    field('LastName', 'string', { nillable: false }),
    field('Email', 'email'),
    field('Phone', 'phone'),
  ],
};

interface OrgRule {
  name: string;
  formula: string;
}

const EMAIL_FORMAT: OrgRule = {
  name: 'Email_Format',
  formula: 'AND(NOT($Permission.Skip_Rules), NOT(REGEX(Email, "[^@]+@[^@]+\\.[A-Z]{2,4}$")))',
};
const PHONE_FORMAT: OrgRule = {
  name: 'Phone_Format',
  formula: 'NOT(BEGINS(Phone, "+"))',
};

/**
 * An org with these rules on Contact, whose user holds the custom permissions
 * of `held`. `rulesRefused` is what it answers in place of its rules.
 */
function orgWith(rules: OrgRule[], held: string[] = [], rulesRefused?: string) {
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const ruleId = (n: number): string => `03d${String(n).padStart(12, '0')}AAA`;
  const asked: string[] = [];
  const conn = {
    version: '66.0',
    sobject: () => ({
      describe: async () => CONTACT,
      create: async () => {
        throw new Error('a dry run writes nothing');
      },
    }),
    describe: async () => CONTACT,
    describeGlobal: async () => ({ sobjects: [{ name: 'Contact', createable: true }] }),
    query: async (soql: string) => {
      asked.push(soql);
      if (soql.includes('FROM Organization')) {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      return page(
        soql.includes('FROM UserSetupEntityAccess')
          ? held.map((DeveloperName) => ({ NamespacePrefix: null, DeveloperName }))
          : [],
      );
    },
    queryMore: async () => page([]),
    tooling: {
      query: async (soql: string) => {
        asked.push(soql);
        if (!soql.includes('FROM ValidationRule WHERE Active = true')) return page([]);
        if (rulesRefused !== undefined) throw new Error(rulesRefused);
        return page(
          rules.map(({ name }, at) => ({
            Id: ruleId(at),
            ValidationName: name,
            NamespacePrefix: null,
            ErrorDisplayField: null,
            ErrorMessage: `${name} says no`,
            EntityDefinition: { QualifiedApiName: 'Contact' },
          })),
        );
      },
      queryMore: async () => page([]),
    },
    request: async ({ body }: { body: string }) => ({
      compositeResponse: (
        JSON.parse(body) as { compositeRequest: Array<{ url: string; referenceId: string }> }
      ).compositeRequest.map(({ url, referenceId }) => {
        const id = url.slice(url.lastIndexOf('/') + 1);
        return {
          referenceId,
          httpStatusCode: 200,
          body: {
            Id: id,
            Metadata: { errorConditionFormula: rules[Number(id.slice(3, 15))]?.formula },
          },
        };
      }),
    }),
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return {
    /** How many times the org was asked for its rules. */
    listed: () => asked.filter((soql) => soql.includes('FROM ValidationRule WHERE')).length,
  };
}

const RULE_WORDS = {
  email:
    'reads Email, which the run writes unreachable: refused, a row goes again with another ' +
    'unreachable form — an address once under .test — then without the field, unless the target requires it',
  phone:
    'reads Phone, which the run writes unreachable: refused, a row goes again with another ' +
    'unreachable form — a phone number in up to 3 other layouts of the same fictional number — ' +
    'then without the field, unless the target requires it',
};

describe('the validation rules a dry run of sandforge seed names', () => {
  let stdout: string[];
  let stderr: string[];
  let folder: string;

  beforeEach(() => {
    stdout = [];
    stderr = [];
    muteLifts.rules = [];
    folder = mkdtempSync(join(tmpdir(), 'seed-form-rules-'));
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    rmSync(folder, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** A dry run of a template of contacts, one entry per list of the fields it draws. */
  async function dryRun(entries: string[][], ...extra: string[]): Promise<void> {
    const file = join(folder, 'template.json');
    const type: Readonly<Record<string, string>> = { Email: 'email', Phone: 'phone' };
    writeFileSync(
      file,
      JSON.stringify({
        name: 'contacts',
        strategy: 'faker',
        objects: entries.map((fields) => ({
          objectApiName: 'Contact',
          recordCount: 2,
          insertOrder: 0,
          excludedFields: [],
          fieldRules: [
            { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
            ...fields.map((name) => ({
              fieldApiName: name,
              fieldType: type[name],
              ruleType: 'faker',
              config: { fakerMethod: name === 'Email' ? 'internet.email' : 'phone.number' },
            })),
          ],
        })),
      }),
    );
    await main([
      'node',
      'sandforge-seed.ts',
      '--target',
      'TGT',
      '--template-file',
      file,
      '--locale',
      'en_US',
      '--seed',
      '7',
      '--dry-run',
      ...extra,
    ]);
  }

  const named = (out: string[]): string[] =>
    out
      .join('')
      .split('\n')
      .filter((line) => line.includes('validation rule'))
      .map((line) => line.trim());

  const inJson = (): unknown =>
    (JSON.parse(stdout.join('')) as { contactPointRules?: unknown }).contactPointRules;

  it('names no rule a custom permission of its user lifts, and names it for a user who lacks it', async () => {
    orgWith([EMAIL_FORMAT, PHONE_FORMAT], ['Skip_Rules']);
    await dryRun([['Email', 'Phone']]);
    expect(named(stdout)).toEqual([
      `[dry-run] Contact: validation rule Phone_Format ${RULE_WORDS.phone}`,
    ]);

    stdout.length = 0;
    orgWith([EMAIL_FORMAT]);
    await dryRun([['Email', 'Phone']]);
    expect(named(stdout)).toEqual([
      `[dry-run] Contact: validation rule Email_Format ${RULE_WORDS.email}`,
    ]);
  });

  it('names no rule the mute of the run lifts', async () => {
    muteLifts.rules = ['Email_Format'];
    orgWith([EMAIL_FORMAT]);
    await dryRun([['Email']], '--mute-automation');

    expect(named(stdout)).toEqual([]);
  });

  it('leaves out a rule only a change of a record meets', async () => {
    orgWith([{ name: 'Email_Kept', formula: 'ISCHANGED(Email)' }]);
    await dryRun([['Email']]);

    expect(named(stdout)).toEqual([]);
  });

  it('names, for a second entry of an object, the rules on the fields that entry draws, each once', async () => {
    const org = orgWith([EMAIL_FORMAT, PHONE_FORMAT]);
    await dryRun([['Phone'], ['Phone', 'Email'], ['Phone', 'Email']]);

    expect(named(stdout)).toEqual([
      `[dry-run] Contact: validation rule Phone_Format ${RULE_WORDS.phone}`,
      `[dry-run] Contact: validation rule Email_Format ${RULE_WORDS.email}`,
    ]);
    // The org lists the rules of an object once, however many entries write it.
    expect(org.listed()).toBe(1);
  });

  it('gives the same rules under --json, where an assistant reads them, and none under a real answer of none', async () => {
    orgWith([EMAIL_FORMAT, PHONE_FORMAT]);
    await dryRun([['Phone'], ['Email']], '--json');
    expect(inJson()).toEqual({
      rules: [
        {
          objectApiName: 'Contact',
          name: 'Phone_Format',
          message: 'Phone_Format says no',
          reads: ['Phone'],
        },
        {
          objectApiName: 'Contact',
          name: 'Email_Format',
          message: 'Email_Format says no',
          reads: ['Email'],
        },
      ],
    });

    stdout.length = 0;
    orgWith([EMAIL_FORMAT], ['Skip_Rules']);
    await dryRun([['Email']], '--json');
    expect(inJson()).toEqual({ rules: [] });
  });

  it('says why the org would not list its rules, once, and never takes it for no rule', async () => {
    orgWith([EMAIL_FORMAT], [], 'INSUFFICIENT_ACCESS: no Tooling access');
    await dryRun([['Email'], ['Phone']]);
    expect(named(stdout)).toEqual([
      '[dry-run] Contact: the validation rules of the target could not be listed ' +
        '(INSUFFICIENT_ACCESS: no Tooling access): one may refuse the emails and phone numbers ' +
        'the run writes unreachable',
    ]);

    stdout.length = 0;
    await dryRun([['Email']], '--json');
    expect(inJson()).toEqual({ rules: [], unread: 'INSUFFICIENT_ACCESS: no Tooling access' });
  });
});
