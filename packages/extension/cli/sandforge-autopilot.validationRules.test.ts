import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What the target runs, as the reader Forge's clone command reads it with
// would answer: no automation.
const readAutomation = vi.hoisted(() => vi.fn());
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: readAutomation }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';
import { countingConnection, largeOrg } from '../src/test/largeOrg';

/** The command line, after the script's own two words. */
const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  ...rest,
];

/** An id of a validation rule, shaped as the org gives one. */
const ruleId = (n: number): string => `03d00000000${String(n).padStart(4, '0')}AAA`;

/** An active validation rule of the target, as the Tooling API lists it. */
function ruleRow(n: number, name: string, objectApiName: string, field: string | null = null) {
  return {
    Id: ruleId(n),
    ValidationName: name,
    NamespacePrefix: null,
    ErrorDisplayField: field,
    ErrorMessage: `${name.replace(/_/g, ' ')}.`,
    EntityDefinition: { QualifiedApiName: objectApiName },
  };
}

/**
 * The target's rules, as on the org where a plan of six records wrote none:
 * one refuses the accounts of a record type for a user who holds a custom
 * permission and not the bypass; one the user's own permission keeps quiet;
 * one a change alone meets; one on the contacts, lifted by a permission the
 * user does not hold. Neutral names: the real ones are a client's.
 */
const RULES = [
  ruleRow(1, 'Partner_Only', 'Account'),
  ruleRow(2, 'Phone_Required', 'Account', 'Phone'),
  ruleRow(3, 'Locked_Once_Sent', 'Account'),
  ruleRow(4, 'Email_Format', 'Contact', 'Email'),
];
const FORMULAS: Record<string, string> = {
  [ruleId(1)]:
    "AND(RecordType.DeveloperName = 'Partner', $Permission.Edit_Partners_Only, " +
    'NOT($Permission.Account_Bypass_Rules))',
  [ruleId(2)]: 'AND(ISBLANK(Phone), NOT($Permission.Edit_Partners_Only))',
  [ruleId(3)]: 'ISCHANGED(Status__c)',
  [ruleId(4)]: 'AND(NOT(ISBLANK(Email)), NOT($Permission.Contact_Bypass_Rules))',
};

/** The target refusing every account with the words of a rule, as the org did, and writing the rest. */
async function accountsRefused(records: unknown[], objectApiName?: string) {
  return records.map((_, i) =>
    objectApiName === 'Account'
      ? {
          success: false,
          errors: [
            {
              statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              message: 'Partner Only.',
              fields: [] as string[],
            },
          ],
        }
      : { id: `new-${i}`, success: true, errors: [] },
  );
}

/**
 * A source and a target over the same large org, the target with its rules,
 * their formulas retrieved by id in Tooling composites, and the custom
 * permissions its user holds. `listRules` refuses the list when it throws.
 */
function orgs(listRules: () => unknown[] = () => RULES) {
  const org = largeOrg();
  const source = countingConnection(org);
  const target = countingConnection(org);
  const create = vi.fn(
    async (
      records: unknown[],
      _objectApiName?: string,
    ): Promise<
      Array<{
        id?: string;
        success: boolean;
        errors: Array<{ statusCode: string; message: string; fields?: string[] }>;
      }>
    > => records.map((_, i) => ({ id: `new-${i}`, success: true, errors: [] })),
  );
  const toolingAsked: string[] = [];
  const conn = {
    ...target.conn,
    version: '66.0',
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        return {
          records: [{ Id: '00D000000000001AAA', IsSandbox: true }],
          totalSize: 1,
          done: true as const,
        };
      }
      if (soql.includes('FROM UserSetupEntityAccess')) {
        return {
          records: [{ DeveloperName: 'Edit_Partners_Only', NamespacePrefix: null }],
          totalSize: 1,
          done: true as const,
        };
      }
      return target.conn.query(soql);
    },
    tooling: {
      ...target.conn.tooling,
      query: async (soql: string) => {
        toolingAsked.push(soql);
        const records = soql.includes('FROM ValidationRule WHERE Active')
          ? listRules()
          : soql.includes('FROM FieldDefinition')
            ? [
                { QualifiedApiName: 'Phone', Label: 'Phone' },
                { QualifiedApiName: 'Email', Label: 'Email' },
              ]
            : [];
        return { records, totalSize: records.length, done: true as const };
      },
    },
    request: vi.fn(async (req: unknown): Promise<Record<string, unknown>> => {
      const { url, body } = (req ?? {}) as { url?: string; body?: string };
      if (url === '/tooling/composite') {
        const asked = (
          JSON.parse(body ?? '{}') as {
            compositeRequest: Array<{ url: string; referenceId: string }>;
          }
        ).compositeRequest;
        return {
          compositeResponse: asked.map(({ url: sub, referenceId }) => {
            const id = sub.slice(sub.lastIndexOf('/') + 1);
            return {
              referenceId,
              httpStatusCode: 200,
              body: { Id: id, Metadata: { errorConditionFormula: FORMULAS[id] } },
            };
          }),
        };
      }
      return {
        DataStorageMB: { Max: 200, Remaining: 150 },
        SingleEmail: { Max: 15, Remaining: 15 },
      };
    }),
    sobject: (name: string) => ({
      ...target.conn.sobject(name),
      create: (records: unknown[]) => create(records, name),
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : conn) as never,
  );
  return { create, toolingAsked };
}

describe("sandforge-autopilot — the target's validation rules", () => {
  let out: string[];
  let err: string[];

  beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
    readAutomation.mockReset();
    readAutomation.mockResolvedValue({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('lists with --plan-only, by object, the rules that may refuse the inserts, and whether the user the run writes as holds what lifts each', async () => {
    // Run for real, the plan said six records and nothing else; the run
    // wrote none, its three accounts refused by a rule it never read.
    orgs();

    await main(argv('--object', 'Account', '--object', 'Contact', '--plan-only', '--json'));

    const printed = JSON.parse(out.join('')) as {
      validationRules: unknown;
      plan: { waves: Array<{ objects: string[] }> };
    };
    // In the order the plan writes its objects, then by name.
    expect(printed.plan.waves.flatMap((wave) => wave.objects)).toEqual(['Account', 'Contact']);
    expect(printed.validationRules).toEqual({
      rules: [
        {
          objectApiName: 'Account',
          name: 'Partner_Only',
          message: 'Partner Only.',
          liftedBy: ['Account_Bypass_Rules'],
        },
        {
          objectApiName: 'Account',
          name: 'Phone_Required',
          message: 'Phone Required.',
          field: 'Phone',
          liftedBy: ['Edit_Partners_Only'],
          held: ['Edit_Partners_Only'],
          // Its formula reads the phone, which the run writes unreachable.
          readsUnreachable: ['Phone'],
        },
        {
          objectApiName: 'Contact',
          name: 'Email_Format',
          message: 'Email Format.',
          field: 'Email',
          liftedBy: ['Contact_Bypass_Rules'],
          readsUnreachable: ['Email'],
        },
      ],
      onChangeOnly: [{ objectApiName: 'Account', names: ['Locked_Once_Sent'] }],
    });
    const lines = err.join('');
    expect(lines).toContain(
      '      reads Email, which the run writes unreachable: refused, a row goes again with ' +
        'another unreachable form — an address once under .test, a phone number in up to 3 ' +
        'other layouts of the same fictional number — then without the field, unless the target requires it\n',
    );
    expect(lines).toContain(
      'validation rules: those of TGT that may refuse these inserts, read from its metadata; ' +
        'the plan does not evaluate them, the org does as each record goes in',
    );
    expect(lines).toContain('    Partner_Only: "Partner Only."\n');
    expect(lines).toContain(
      '      lifted for a user who holds $Permission.Account_Bypass_Rules, which the user ' +
        'the run writes as does not\n',
    );
    expect(lines).toContain('    Phone_Required on Phone: "Phone Required."\n');
    expect(lines).toContain(
      '      kept quiet for this run: the user it writes as holds $Permission.Edit_Partners_Only\n',
    );
    expect(lines).toContain(
      '  left out of them, their formula holding only on a change of a record, which an ' +
        'insert never is; the second pass, which fills lookups and gives statuses back, ' +
        'may meet them: Account: Locked_Once_Sent\n',
    );
  });

  it('points a record a rule refused at the rule the plan listed, by the words the org refused it with', async () => {
    const { create } = orgs();
    create.mockImplementation(accountsRefused);

    await main(argv('--object', 'Account', '--object', 'Contact'));

    const lines = out.join('');
    expect(lines).toMatch(
      /Account +written 0 .*\n +FIELD_CUSTOM_VALIDATION_EXCEPTION x\d+: Partner Only\.\n/,
    );
    expect(lines).toContain(
      '        refused by Partner_Only, among the validation rules the plan listed above: ' +
        'lifted for a user who holds $Permission.Account_Bypass_Rules, which the user the run ' +
        'writes as does not\n',
    );
  });

  it('points at the list a refusal whose words no rule of its object says', async () => {
    const { create } = orgs();
    create.mockImplementation(async (records: unknown[], objectApiName?: string) =>
      (await accountsRefused(records, objectApiName)).map((outcome) =>
        outcome.success
          ? outcome
          : { ...outcome, errors: [{ ...outcome.errors[0], message: 'Words of another rule.' }] },
      ),
    );

    await main(argv('--object', 'Account'));

    expect(out.join('')).toContain(
      '        refused by a validation rule of the target: the plan listed above those that may ' +
        'refuse these inserts\n',
    );
  });

  it('says the rules with the summary of a real run, which a pipeline reads with its refusals', async () => {
    const { create } = orgs();
    create.mockImplementation(accountsRefused);

    await main(argv('--object', 'Account', '--json'));

    const printed = JSON.parse(out.join('')) as {
      validationRules: { rules: Array<{ name: string }> };
    };
    expect(printed.validationRules.rules.map((rule) => rule.name)).toEqual([
      'Partner_Only',
      'Phone_Required',
    ]);
  });

  it('says the rules could not be listed when the target refuses the list, and plans all the same', async () => {
    orgs(() => {
      throw new Error('INSUFFICIENT_ACCESS: no Tooling access');
    });

    await main(argv('--object', 'Account', '--plan-only', '--json'));

    const printed = JSON.parse(out.join('')) as {
      validationRules: unknown;
      plan: { totalRecords: number };
    };
    expect(printed.validationRules).toEqual({
      rules: [],
      unread: 'INSUFFICIENT_ACCESS: no Tooling access',
    });
    expect(printed.plan.totalRecords).toBeGreaterThan(0);
    expect(err.join('')).toContain(
      'validation rules: those of TGT could not be listed (INSUFFICIENT_ACCESS: no Tooling access): any of them may refuse a record\n',
    );
  });

  describe('its duplicate rules, out of the same read of what it runs', () => {
    /** The target's rules, one on the contacts alone, as the automation reader answers them. */
    const contactRule = () =>
      readAutomation.mockResolvedValue({
        objectsRead: ['Account', 'Contact'],
        objects: [
          {
            objectApiName: 'Contact',
            flows: [],
            triggers: [],
            duplicateRules: [{ name: 'Same contact', developerName: 'Same_Contact' }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 6,
      });
    const NAMED = { objects: [{ objectApiName: 'Contact', rules: ['Same contact'] }] };
    const STAYS =
      'a duplicate record set, stays in TGT, empty, once its records are deleted by hand: ' +
      'a rewind to a checkpoint taken first (--checkpoint-first) deletes it with them\n';

    it('are named by the plan, with what stays of what one reports', async () => {
      orgs();
      contactRule();

      await main(argv('--object', 'Account', '--object', 'Contact', '--dry-run', '--json'));

      expect(JSON.parse(out.join(''))).toMatchObject({ duplicateRules: NAMED });
      const lines = err.join('');
      expect(lines).toContain(
        'duplicate rules: those of TGT active on what the plan writes\n  Contact: Same contact\n',
      );
      expect(lines).toContain(STAYS);
    });

    it('are named again by the summary, on what the run wrote', async () => {
      orgs();
      contactRule();

      await main(argv('--object', 'Account', '--object', 'Contact'));

      const summary = out.join('').split('\nstatus:  ')[1] ?? '';
      expect(summary).toContain(
        '  duplicate rules: those of TGT active on what the run wrote\n' +
          '    Contact: Same contact\n',
      );
      expect(summary).toContain(STAYS);
    });

    it('are in the JSON of a run, and in neither where none of what it wrote is watched', async () => {
      orgs();
      contactRule();
      await main(argv('--object', 'Contact', '--json'));
      expect(JSON.parse(out.join(''))).toMatchObject({ duplicateRules: NAMED });

      out = [];
      const { create } = orgs();
      create.mockImplementation(async (records: unknown[], objectApiName?: string) =>
        objectApiName === 'Contact'
          ? records.map(() => ({
              success: false,
              errors: [{ statusCode: 'DUPLICATES_DETECTED', message: 'Use the one there.' }],
            }))
          : records.map((_, i) => ({ id: `new-${i}`, success: true, errors: [] })),
      );
      await main(argv('--object', 'Account', '--object', 'Contact', '--json'));
      expect(JSON.parse(out.join(''))).not.toHaveProperty('duplicateRules');
    });

    it('are said unread when the target would not say what it runs', async () => {
      orgs();
      readAutomation.mockRejectedValue(new Error('INSUFFICIENT_ACCESS'));

      await main(argv('--object', 'Contact', '--dry-run', '--json'));

      expect(JSON.parse(out.join(''))).toMatchObject({
        duplicateRules: { objects: [], unread: 'INSUFFICIENT_ACCESS' },
      });
      expect(err.join('')).toContain(
        'duplicate rules: those of TGT could not be read (INSUFFICIENT_ACCESS): one that blocks ' +
          'may refuse a record, one that reports leaves duplicate record sets\n',
      );
    });
  });
});
