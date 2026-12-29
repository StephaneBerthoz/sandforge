import { describe, expect, it, vi } from 'vitest';
import {
  readSeedContactPointRules,
  readSeedContactPoints,
  seedDryRunRules,
} from './seedContactPointRules.js';

const ruleId = (n: number): string => `03d${String(n).padStart(12, '0')}AAA`;
const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  ...over,
});

interface OrgRule {
  name: string;
  object: string;
  formula: string;
  message?: string;
  field?: string;
}

/** An org with the rules given, and contacts whose email a rule and the org itself may want. */
function orgWith(rules: OrgRule[], held: string[] = []) {
  const described = vi.fn(async (objectApiName: string) => ({
    name: objectApiName,
    fields: [
      field('LastName', 'string', { nillable: false }),
      field('Email', 'email'),
      field('Assistant_Mail__c', 'email', { nillable: false }),
      field('Phone', 'phone'),
      field('Direct_Line__c', 'phone'),
      field('Mobile_Users__c', 'double'),
      field('Description', 'textarea'),
    ],
  }));
  const conn = {
    version: '66.0',
    query: async () => page(held.map((DeveloperName) => ({ NamespacePrefix: '', DeveloperName }))),
    queryMore: async () => page([]),
    sobject: (objectApiName: string) => ({ describe: () => described(objectApiName) }),
    tooling: {
      query: async (soql: string) =>
        soql.includes('FROM ValidationRule WHERE Active = true')
          ? page(
              rules.map((rule, i) => ({
                Id: ruleId(i),
                ValidationName: rule.name,
                NamespacePrefix: null,
                ErrorDisplayField: rule.field ?? null,
                ErrorMessage: rule.message ?? '',
                EntityDefinition: { QualifiedApiName: rule.object },
              })),
            )
          : page([]),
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
  return { conn: conn as never, described };
}

const EMAIL_FORMAT: OrgRule = {
  name: 'Email_Format',
  object: 'Contact',
  formula: 'NOT(REGEX(Email, "[^@]+@[^@]+\\.[A-Z]{2,4}$"))',
  message: 'Give a real address.',
  field: 'Email',
};

describe('readSeedContactPointRules', () => {
  it('names the rules whose formula reads an email or a phone field, with its words, and no other', async () => {
    const { conn } = orgWith([
      EMAIL_FORMAT,
      { name: 'Mail_Or_Phone', object: 'Contact', formula: 'Assistant_Mail__c = Phone' },
      // What it leaves: a rule on a text, and one only a change meets.
      { name: 'Say_Why', object: 'Contact', formula: 'ISBLANK(Description)' },
      { name: 'Email_Kept', object: 'Contact', formula: 'ISCHANGED(Email)' },
    ]);

    expect(await readSeedContactPointRules(conn, ['Contact'])).toEqual({
      rules: [
        {
          objectApiName: 'Contact',
          name: 'Email_Format',
          message: 'Give a real address.',
          field: 'Email',
          reads: ['Email'],
        },
        {
          objectApiName: 'Contact',
          name: 'Mail_Or_Phone',
          message: '',
          reads: ['Assistant_Mail__c', 'Phone'],
          // The seed fills it, its template with no rule for it or not.
          required: ['Assistant_Mail__c'],
        },
      ],
    });
  });

  it('leaves out a rule a custom permission of the user lifts, and names it for a user who lacks it', async () => {
    const rule = {
      ...EMAIL_FORMAT,
      formula: `AND(NOT($Permission.Skip_Rules), ${EMAIL_FORMAT.formula})`,
    };
    const names = async (held: string[]) =>
      (await readSeedContactPointRules(orgWith([rule], held).conn, ['Contact'])).rules.map(
        ({ name }) => name,
      );

    expect(await names(['Skip_Rules'])).toEqual([]);
    expect(await names([])).toEqual(['Email_Format']);
  });

  it('describes nothing for an org with no rule on the objects', async () => {
    const { conn, described } = orgWith([]);

    expect(await readSeedContactPointRules(conn, ['Contact'])).toEqual({ rules: [] });
    expect(described).not.toHaveBeenCalled();
  });

  it('says why the org would not list its rules, and never throws', async () => {
    const { conn } = orgWith([EMAIL_FORMAT]);
    (conn as { tooling: { query: unknown } }).tooling.query = async () => {
      throw new Error('INSUFFICIENT_ACCESS: no Tooling access');
    };

    expect(await readSeedContactPointRules(conn, ['Contact'])).toEqual({
      rules: [],
      unread: 'INSUFFICIENT_ACCESS: no Tooling access',
    });
    expect((await readSeedContactPointRules({} as never, ['Contact'])).unread).toBeDefined();
  });
});

describe('seedDryRunRules', () => {
  const EMAIL = [{ LastName: 'Roe', Email: 'ana@courriel.test' }];
  const LIFTED = {
    ...EMAIL_FORMAT,
    formula: `AND(NOT($Permission.Skip_Rules), ${EMAIL_FORMAT.formula})`,
  };

  it('names the rules the panel names, and no other: held by the user, lifted by the mute, met on a change', async () => {
    const said = async (held: string[], lifted?: Parameters<typeof seedDryRunRules>[1]) => {
      const { conn } = orgWith(
        [LIFTED, { name: 'Email_Kept', object: 'Contact', formula: 'ISCHANGED(Email)' }],
        held,
      );
      const rules = seedDryRunRules(conn, lifted);
      const lines = await rules.linesOf('Contact', EMAIL);
      expect(lines).toHaveLength(rules.met().rules.length);
      // What the panel reads of the same org, whose confirmation knows no mute here.
      if (!lifted) {
        expect(rules.met()).toEqual(await readSeedContactPointRules(conn, ['Contact']));
      }
      return rules.met().rules.map(({ name }) => name);
    };

    expect(await said([])).toEqual(['Email_Format']);
    expect(await said(['Skip_Rules'])).toEqual([]);
    expect(
      await said(
        [],
        [
          {
            objectApiName: 'contact',
            kind: 'validationRule',
            name: 'Email_Format',
            permission: 'Skip_Rules',
            permissionSet: 'Skip_Rules_Set',
          },
        ],
      ),
    ).toEqual([]);
  });

  it('names a rule again for an entry that draws another field it reads, and asks the org once', async () => {
    const { conn } = orgWith([
      { name: 'Mail_Or_Phone', object: 'Contact', formula: 'Email = Phone' },
    ]);
    const query = vi.spyOn(
      (conn as { tooling: { query: (soql: string) => unknown } }).tooling,
      'query',
    );
    const listed = () =>
      query.mock.calls.filter(([soql]) => soql.includes('FROM ValidationRule WHERE Active = true'))
        .length;
    const rules = seedDryRunRules(conn);

    expect(await rules.linesOf('Contact', [{ LastName: 'Roe' }])).toEqual([]);
    expect(listed()).toBe(0);
    expect(await rules.linesOf('Contact', EMAIL)).toEqual([
      expect.stringContaining('validation rule Mail_Or_Phone reads Email, which'),
    ]);
    expect(await rules.linesOf('Contact', EMAIL)).toEqual([]);
    expect(await rules.linesOf('Contact', [{ ...EMAIL[0], Phone: '+33 6 39 98 00 01' }])).toEqual([
      expect.stringContaining('validation rule Mail_Or_Phone reads Email, Phone, which'),
    ]);
    expect(rules.met().rules).toEqual([
      { objectApiName: 'Contact', name: 'Mail_Or_Phone', message: '', reads: ['Email', 'Phone'] },
    ]);
    expect(listed()).toBe(1);
  });

  it('names the rule when the org would not say what its user holds', async () => {
    const { conn } = orgWith([LIFTED]);
    (conn as { query: unknown }).query = async () => {
      throw new Error('INSUFFICIENT_ACCESS');
    };

    expect(await seedDryRunRules(conn).linesOf('Contact', EMAIL)).toHaveLength(1);
  });
});

describe('readSeedContactPoints', () => {
  const inTime = <T>(_what: string, read: () => Promise<T>): Promise<T> => read();

  it('gives the fields that hold one or are named for one, by the types of the org, each object described once', async () => {
    const { conn, described } = orgWith([EMAIL_FORMAT]);

    const read = await readSeedContactPoints(conn, ['Contact', 'Case'], inTime);

    const fields = [
      { name: 'Email', type: 'email' },
      { name: 'Assistant_Mail__c', type: 'email' },
      { name: 'Phone', type: 'phone' },
      { name: 'Direct_Line__c', type: 'phone' },
      { name: 'Mobile_Users__c', type: 'double' },
    ];
    expect(read.contactPointFields).toEqual([
      { objectApiName: 'Contact', fields },
      { objectApiName: 'Case', fields },
    ]);
    expect(read.contactPointRules.rules.map(({ name }) => name)).toEqual(['Email_Format']);
    expect(described.mock.calls.map(([name]) => name).sort()).toEqual(['Case', 'Contact']);
  });

  it('leaves out an object the org would not describe, and goes on past a read out of time', async () => {
    const { conn, described } = orgWith([]);
    described.mockImplementationOnce(async () => {
      throw new Error('NOT_FOUND');
    });

    expect(
      (await readSeedContactPoints(conn, ['Gone__c', 'Contact'], inTime)).contactPointFields.map(
        ({ objectApiName }) => objectApiName,
      ),
    ).toEqual(['Contact']);
    expect(
      await readSeedContactPoints(conn, ['Contact'], (what) =>
        Promise.reject(new Error(`${what} timed out`)),
      ),
    ).toEqual({
      contactPointRules: { rules: [], unread: 'seed validation rules timed out' },
      contactPointFields: [],
    });
  });
});
