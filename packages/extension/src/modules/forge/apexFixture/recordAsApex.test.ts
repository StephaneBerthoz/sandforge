import { describe, expect, it, vi } from 'vitest';
import type {
  ForgeClassificationResult,
  ForgeConfig,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';
import { personalFieldsOfMode } from '../../dataops/everyPersonalField.js';
import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { UnreadClassification } from '../../../core/precheck/unreadClassification.js';
import type { GraphDiscoveryService } from '../GraphDiscoveryService.js';
import {
  ACCOUNT,
  BUSINESS_HOURS,
  CASE,
  CASE_GRAPH,
  CONTACT,
  OWNER,
  PERSONAL,
  caseOrg,
  detect,
  field,
  id,
  lookup,
} from '../../../test/caseOrg.js';
import { APEX_TEXT_LITERAL, type ApexTestClassWritten } from './apexTestClass.js';
import { planRecordAsApex, recordAsApexClass, type RecordAsApexDeps } from './recordAsApex.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** One org, both the source and the target of the clone, as the class is made. */
const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: CASE,
  depth: 'direct',
  sourceOrgId: 'dev',
  targetOrgId: 'dev',
  anonymizePII: true,
  anonymizationMode: 'everything',
  skipEmpty: true,
  batchSize: 'auto',
};

/** The org classifies no field of any object. */
const NOTHING_CLASSIFIED: ForgeClassificationResult = { objects: [], requests: 1, refused: [] };

/** What discovery reads for a class: the fields its names tell, and what `classify` answers. */
const discoveryWhere = (
  classify: (objects: readonly string[]) => ForgeClassificationResult | undefined,
): GraphDiscoveryService =>
  ({
    personalFields: vi.fn(detect),
    readClassification: vi.fn(async (_org: string, objects: readonly string[]) =>
      classify(objects),
    ),
  }) as unknown as GraphDiscoveryService;

/** The class of the case of the org, its graph and its reads as given. */
async function classOf(
  reads: ForgeExecutorDeps,
  more: {
    config?: Partial<ForgeConfig>;
    graph?: ForgeGraph;
    classification?: ForgeClassificationResult | null;
    unread?: UnreadClassification[];
    accepted?: readonly string[];
    discovery?: GraphDiscoveryService;
    deps?: Pick<RecordAsApexDeps, 'askUnread' | 'onClassified'>;
  } = {},
): ReturnType<typeof recordAsApexClass> {
  const readsNone = more.classification === null;
  const discovery =
    more.discovery ?? discoveryWhere(() => (readsNone ? undefined : NOTHING_CLASSIFIED));
  return recordAsApexClass(
    { reads, discovery, apiVersion: '62.0', ...more.deps },
    {
      config: { ...CONFIG, ...more.config },
      graph: more.graph ?? CASE_GRAPH,
      defaultClassName: 'CaseTestSetup',
      ...(more.classification === null
        ? {}
        : { classification: more.classification ?? { objects: [], requests: 3, refused: [] } }),
      ...(more.unread ? { unread: more.unread } : {}),
      ...(more.accepted ? { accepted: more.accepted } : {}),
    },
    'CaseTestSetup',
  );
}

function written(result: Awaited<ReturnType<typeof classOf>>): ApexTestClassWritten {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result;
}

describe('the Apex test class of a record of an org', () => {
  it('holds no personal value of the records read, in the field that held it or in another', async () => {
    const reads = caseOrg();
    const result = written(await classOf(reads));
    for (const value of PERSONAL) expect(result.cls).not.toContain(value);
    expect(result.cls).toContain(`Description = '${APEX_TEXT_LITERAL}'`);
    // The clone redacts a text for its own record's name: the contact's stayed in the case's.
    expect(result.cls).toContain(`Reason_Given__c = '${APEX_TEXT_LITERAL}'`);
    expect(result.cls).not.toContain('Website = ');
    expect(result.cls).toContain("Ledger_Key__c = 'account1'");
    expect(result.textsReplaced).toEqual([
      'Account.BillingStreet',
      'Account.Ledger_Key__c',
      'Case.Description',
      'Case.Reason_Given__c',
      'Contact.MailingStreet',
    ]);
    // The rest is the org's own, and the header says which to read.
    expect(result.cls).toContain("Subject = 'Water heater leaking'");
    expect(result.textsAsRead).toEqual(['Account.Site', 'Case.Subject']);
    expect(result.cls).toContain('// As the org holds them: Account.Site, Case.Subject.');
    // Said as what was done, not as what no longer stands there.
    expect(result.cls).toMatch(
      /were looked for in them.*\n.*stays: read\n\/\/ these fields before/,
    );
  });

  it('creates the case, its account and its contact, and writes nothing to the org', async () => {
    const reads = caseOrg();
    const result = written(await classOf(reads));
    expect(result.cls).toContain('AccountId = account1.Id');
    expect(result.cls).toContain('ContactId = contact1.Id');
    expect(result.objects).toEqual([
      { objectApiName: 'Account', records: 1 },
      { objectApiName: 'Contact', records: 1 },
      { objectApiName: 'Case', records: 1 },
    ]);
    expect(result.notCreated).toEqual([]);
    expect(reads.insertRecords).not.toHaveBeenCalled();
    expect(reads.updateRecords).not.toHaveBeenCalled();
  });

  it('names every field the record holds and the class leaves out, no Id of the org printed', async () => {
    const result = written(await classOf(caseOrg()));
    expect(result.leftOut).toEqual([
      { objectApiName: 'Account', field: 'BillingCountry', records: 1, why: 'personal' },
      { objectApiName: 'Account', field: 'OwnerId', records: 1, why: 'user' },
      { objectApiName: 'Account', field: 'Website', records: 1, why: 'personal' },
      { objectApiName: 'Case', field: 'Contact_Since_Birth__c', records: 1, why: 'personal' },
      { objectApiName: 'Case', field: 'Origin_Record__c', records: 1, why: 'orgRecord' },
      { objectApiName: 'Case', field: 'Support_Hours__c', records: 1, why: 'orgRecord' },
      { objectApiName: 'Contact', field: 'Birthdate', records: 1, why: 'personal' },
    ]);
    expect(result.cls).toContain(
      '//   Case.Support_Hours__c (1 record(s)): names a record of the org the class does not create.',
    );
    for (const recordId of [ACCOUNT, CONTACT, CASE, OWNER, BUSINESS_HOURS]) {
      expect(result.cls).not.toContain(recordId.slice(0, 15));
    }
    // Apex refuses a class that sets it, whatever the describe says.
    expect(result.cls).not.toContain('CreatedDate');
  });

  /** The org of the case, the case holding `fields` besides. */
  function caseHolding(fields: Record<string, unknown>): ForgeExecutorDeps {
    const reads = caseOrg();
    const { queryRecords } = reads;
    reads.queryRecords = async (org, soql) =>
      (await queryRecords(org, soql)).map((row) =>
        row['Id'] === CASE ? { ...row, ...fields } : row,
      );
    return reads;
  }

  /** The org of the case, the case holding fields of the org's own besides. */
  function caseWithFields(held: ReadonlyArray<[FieldInfo, unknown]>): ForgeExecutorDeps {
    const reads = caseHolding(Object.fromEntries(held.map(([f, value]) => [f.name, value])));
    const { describeFields } = reads;
    reads.describeFields = async (org, object) => [
      ...(await describeFields(org, object)),
      ...(object === 'Case' ? held.map(([f]) => f) : []),
    ];
    return reads;
  }

  it('leaves out a number, a list value or a date that holds a personal value of the records read', async () => {
    const held: Array<[FieldInfo, unknown]> = [
      [field('Badge__c', { type: 'double' }), 33612345678],
      [field('Line__c', { type: 'double' }), 612345678],
      [field('Since__c', { type: 'double' }), 9021984],
      [field('Adviser__c', { type: 'picklist' }), 'Garnier (VIP)'],
      [field('Followed_By__c', { type: 'multipicklist' }), 'Support;Garnier (VIP)'],
      // Midnight of the birthdate, as an org east of Greenwich holds it.
      [field('First_Day__c', { type: 'datetime' }), '1984-02-08T23:00:00.000+0000'],
    ];
    const result = written(await classOf(caseWithFields(held)));
    for (const [{ name }] of held) {
      expect(result.cls).not.toContain(`${name} = `);
      expect(result.leftOut).toContainEqual({
        objectApiName: 'Case',
        field: name,
        records: 1,
        why: 'personal',
      });
      expect(result.valuesAsRead).not.toContain(`Case.${name}`);
    }
    // The year as the class writes a date: an address made up may end on its four digits.
    expect(result.cls).not.toMatch(/612345678|9021984|Garnier|\(1984,/);
  });

  it("makes up a person's number held as a number by the name of its field, whoever else holds it", async () => {
    const result = written(
      await classOf(
        caseWithFields([
          [field('Mobile__c', { type: 'double', precision: 18, scale: 0 }), 33788776655],
          [field('NIR__c', { type: 'double', precision: 18, scale: 0 }), 285077512345678],
          [field('Phone_Count__c', { type: 'double', precision: 18, scale: 0 }), 12],
        ]),
      ),
    );
    expect(result.cls).toMatch(/Mobile__c = 3363998\d{4}\.0/);
    expect(result.cls).toMatch(/NIR__c = [1-9]\d{14}\.0/);
    expect(result.cls).not.toMatch(/33788776655|285077512345678/);
    expect(result.cls).toContain('Phone_Count__c = 12.0');
  });

  it('writes 0 for such a number the record cannot go without, and keeps such a list value to be read', async () => {
    const required = { nillable: false };
    const result = written(
      await classOf(
        caseWithFields([
          [field('Badge__c', { type: 'double', ...required }), 33612345678],
          [field('Line__c', { type: 'int', ...required }), 612345678],
          [field('Key__c', { type: 'double', externalId: true, ...required }), 612345678],
          [field('Adviser__c', { type: 'picklist', ...required }), 'Garnier (VIP)'],
        ]),
      ),
    );
    expect(result.cls).toContain('Badge__c = 0.0');
    expect(result.cls).toContain('Line__c = 0,');
    // One number for every record would be a duplicate in a field held unique.
    expect(result.cls).toMatch(/Key__c = [1-9]\d*\.0/);
    expect(result.cls).not.toContain('612345678');
    expect(result.textsReplaced).toEqual(
      expect.arrayContaining(['Case.Badge__c', 'Case.Key__c', 'Case.Line__c']),
    );
    expect(result.cls).toContain("Adviser__c = 'Garnier (VIP)'");
    expect(result.valuesAsRead).toEqual(['Case.Adviser__c', 'Case.Status']);
  });

  it('writes a made-up website and birthdate the record cannot go without', async () => {
    const required = { nillable: false };
    const graph: ForgeGraph = {
      ...CASE_GRAPH,
      nodes: CASE_GRAPH.nodes.map((node) =>
        node.objectApiName === 'Case'
          ? {
              ...node,
              anonymizeFields: [...(node.anonymizeFields ?? []), 'Website__c', 'Birth_Date__c'],
            }
          : node,
      ),
    };
    const result = written(
      await classOf(
        caseWithFields([
          [field('Website__c', { type: 'url', ...required }), 'https://www.garnier.example'],
          [field('Birth_Date__c', { type: 'date', ...required }), '1984-02-09'],
        ]),
        { graph },
      ),
    );
    expect(result.cls).toContain("Website__c = 'https://example.invalid'");
    expect(result.cls).toContain('Birth_Date__c = Date.newInstance(1970, 1, 1)');
    expect(result.cls).not.toMatch(/garnier|\(1984,/i);
  });

  /** The parts of a custom address of a person, under the suffix the object holds them by. */
  const homeUnder = (suffix: '__s' | '__ps'): Array<[FieldInfo, unknown]> => [
    [field(`Home__Street${suffix}`, { type: 'textarea' }), '4 quai Perrache'],
    [field(`Home__City${suffix}`), 'Villeurbanne'],
    // Starts with a zero, as none a masking makes up does: one drawn again would read as held.
    [field(`Home__PostalCode${suffix}`), '01100'],
    [field(`Home__State${suffix}`), 'Rhône'],
    [field(`Home__Country${suffix}`), 'Belgique'],
    [field(`Home__Latitude${suffix}`, { type: 'double' }), 45.7719],
    [field(`Home__Longitude${suffix}`, { type: 'double' }), 4.8902],
  ];
  const flag = field('IsPersonAccount', { type: 'boolean', createable: false });

  it.each<[whose: string, object: string, Record<string, Array<[FieldInfo, unknown]>>]>([
    ['a contact', 'Contact', { Contact: homeUnder('__s') }],
    [
      'a person account',
      'Account',
      {
        Account: [
          [flag, true],
          [lookup('PersonContactId', 'Contact', { createable: false }), CONTACT],
          [field('LastName'), 'Garnier'],
          ...homeUnder('__ps'),
        ],
        Contact: [[flag, true]],
      },
    ],
  ])(
    'holds nothing of a custom address of %s, and a town made up, not a token',
    async (_whose, object, held) => {
      const reads = caseOrg();
      const { describeFields, queryRecords } = reads;
      const added = (of: string) => held[of] ?? [];
      reads.describeFields = async (org, of) => [
        ...(await describeFields(org, of)),
        ...added(of).map(([f]) => f),
      ];
      reads.queryRecords = async (org, soql) => {
        const of = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
        const more = Object.fromEntries(added(of).map(([f, value]) => [f.name, value]));
        return (await queryRecords(org, soql)).map((row) => ({ ...row, ...more }));
      };
      // The fields discovery tells personal of these, not a list of this test's.
      const personal = (of: string) =>
        personalFieldsOfMode(
          detect,
          of,
          added(of).map(([f]) => ({ ...f, type: f.type ?? 'string' })),
          'everything',
        );
      const graph: ForgeGraph = {
        ...CASE_GRAPH,
        nodes: CASE_GRAPH.nodes.map((node) => ({
          ...node,
          anonymizeFields: [...(node.anonymizeFields ?? []), ...personal(node.objectApiName)],
        })),
      };

      const result = written(await classOf(reads, { graph }));

      expect(result.cls).not.toMatch(/Perrache|Villeurbanne|01100|Rhône|Belgique|45\.77|4\.89/);
      expect(result.cls).not.toMatch(/fake_/i);
      // Its state, its country and its coordinates are left out, and said to be.
      const leftOut = result.leftOut.filter((f) => f.field.startsWith('Home__'));
      expect(leftOut.map((f) => [f.objectApiName, f.field.split('__')[1], f.why])).toEqual([
        [object, 'Country', 'personal'],
        [object, 'Latitude', 'personal'],
        [object, 'Longitude', 'personal'],
        [object, 'State', 'personal'],
      ]);
      expect(result.cls).toMatch(/Home__City__p?s = '[A-Z][a-z ]+'/);
      expect(result.cls).toMatch(/Home__PostalCode__p?s = '\d{5}'/);
    },
  );

  it('names every list value, number, date and checkbox it writes as the org holds it', async () => {
    const result = written(
      await classOf(
        caseWithFields([
          [field('Allergies__c', { type: 'multipicklist' }), 'Penicillin;Latex'],
          [field('Monthly_Salary__c', { type: 'currency' }), 3215.4],
          [field('Visits__c', { type: 'int' }), 3],
          [field('Hospital_Stay__c', { type: 'date' }), '2025-03-14'],
          [field('Seen_At__c', { type: 'datetime' }), '2025-03-14T08:00:00.000+0000'],
          [field('Rounds_At__c', { type: 'time' }), '08:00:00.000Z'],
          [field('On_Sick_Leave__c', { type: 'boolean' }), true],
        ]),
      ),
    );
    const fields = [
      'Case.Allergies__c',
      'Case.Hospital_Stay__c',
      'Case.Monthly_Salary__c',
      'Case.On_Sick_Leave__c',
      'Case.Rounds_At__c',
      'Case.Seen_At__c',
      'Case.Status',
      'Case.Visits__c',
    ];
    expect(result.cls).toContain('Monthly_Salary__c = 3215.4');
    expect(result.valuesAsRead).toEqual(fields);
    expect(result.textsAsRead).toEqual(['Account.Site', 'Case.Subject']);
    const top = result.cls.slice(0, result.cls.indexOf('@IsTest'));
    expect(top).toContain(`//   ${fields.join(', ')}\n`);
    expect(top).toMatch(/Read them too before you commit the class\./);
    // It promises what was done: a field no rule told as personal is as the org holds it.
    expect(top).toMatch(/every field told as\n\/\/ personal holds a made-up value or none/);
    expect(top).not.toContain('every personal field');
  });

  it('names no checkbox the clone unticked as one the org holds so', async () => {
    const reads = caseWithFields([[field('Has_Disability__c', { type: 'boolean' }), true]]);
    const nodes = CASE_GRAPH.nodes.map((n) =>
      n.objectApiName === 'Case'
        ? { ...n, anonymizeFields: [...n.anonymizeFields, 'Has_Disability__c'] }
        : n,
    );
    const result = written(await classOf(reads, { graph: { ...CASE_GRAPH, nodes } }));
    expect(result.cls).toContain('Has_Disability__c = false');
    expect(result.valuesAsRead).toEqual(['Case.Status']);
  });

  it('leaves out an Id of fifteen characters kept as a text, as it does one of eighteen', async () => {
    const held = CASE.slice(0, 15);
    const result = written(await classOf(caseHolding({ Origin_Record__c: held })));
    expect(result.cls).not.toContain(held);
    expect(result.leftOut).toContainEqual({
      objectApiName: 'Case',
      field: 'Origin_Record__c',
      records: 1,
      why: 'orgRecord',
    });
  });

  it.each([
    [
      'the reference of an answered email',
      `Heater [ ref:_00D000000000001._${CASE.slice(0, 15)}:ref ]`,
    ],
    ['the short reference of an answered email', 'Heater [ ref:_00D01abCd._50001xYzW:ref ]'],
    ['the token of an answered email', 'Heater [ thread::x1Y2z3-aBcDeFgH_k:: ]'],
    ['the link of a record', `See https://dev.example.invalid/${CASE}/view`],
    ['the Id of a record of an object it did not read', id('00Q', 7).slice(0, 15)],
  ])('writes a fixed text in place of one that holds %s', async (_what, subject) => {
    const result = written(await classOf(caseHolding({ Subject: subject })));
    expect(result.cls).toContain(`Subject = '${APEX_TEXT_LITERAL}'`);
    expect(result.textsReplaced).toContain('Case.Subject');
    expect(result.textsAsRead).not.toContain('Case.Subject');
  });

  it('says the objects whose fields the org would not say it classifies, to be read before a commit', async () => {
    const refused = [{ objectApiName: 'Case', message: 'INSUFFICIENT_ACCESS' }];
    const result = written(
      await classOf(caseOrg(), { classification: { objects: [], requests: 3, refused } }),
    );
    expect(result.judgedByName).toEqual(['Case']);
    expect(result.cls).toContain('// Personal fields told by their names alone: Case.');
    const all = written(await classOf(caseOrg(), { classification: null }));
    expect(all.judgedByName).toEqual(['Account', 'Case', 'Contact']);
    const none = written(await classOf(caseOrg()));
    expect(none.judgedByName).toEqual([]);
    expect(none.cls).not.toContain('names alone');
  });

  it('is refused before a record is read while an object the org did not say it of is not accepted', async () => {
    const reads = caseOrg();
    const unread = [{ objectApiName: 'Case', message: 'INSUFFICIENT_ACCESS' }];
    const result = await classOf(reads, { unread });
    expect(result).toMatchObject({
      ok: false,
      code: 'CLASSIFICATION_UNREAD',
      message: expect.stringMatching(
        /^dev did not say .* Case \(INSUFFICIENT_ACCESS\)\..* Case\. No class was written\.$/,
      ),
    });
    expect(reads.queryRecords).not.toHaveBeenCalled();
  });

  it('refuses a clone that anonymized nothing', async () => {
    const result = await classOf(caseOrg(), { config: { anonymizePII: false } });
    expect(result).toMatchObject({ ok: false, code: 'APEX_NOT_ANONYMIZED' });
  });

  it('refuses a class one personal field of which the clone left as read, and names it', async () => {
    const nodes = CASE_GRAPH.nodes.map((n) =>
      n.objectApiName === 'Contact'
        ? { ...n, anonymizeFields: n.anonymizeFields.filter((name) => name !== 'Email') }
        : n,
    );
    const result = await classOf(caseOrg(), { graph: { ...CASE_GRAPH, nodes } });
    expect(result).toMatchObject({ ok: false, code: 'APEX_NOT_ANONYMIZED' });
    expect(!result.ok && result.message).toContain('did not anonymize Contact.Email,');
    expect(!result.ok && result.message).toMatch(
      /Choose a smaller depth .* or start from a record .* No class was written\.$/,
    );
  });

  it('refuses a class whose personal number the anonymizer gave back as it was', async () => {
    const reads = caseHolding({ Credit_Score__c: 712 });
    const { describeFields } = reads;
    reads.describeFields = async (org, object) => [
      ...(await describeFields(org, object)),
      ...(object === 'Case' ? [field('Credit_Score__c', { type: 'double' })] : []),
    ];
    reads.anonymize = ({ records }) => records;
    const nodes = CASE_GRAPH.nodes.map((n) => ({
      ...n,
      anonymizeFields:
        n.objectApiName === 'Case' ? [...n.anonymizeFields, 'Credit_Score__c'] : n.anonymizeFields,
    }));
    const result = await classOf(reads, { graph: { ...CASE_GRAPH, nodes } });
    expect(result).toMatchObject({ ok: false, code: 'APEX_NOT_ANONYMIZED' });
    expect(!result.ok && result.message).toContain('did not anonymize Case.Credit_Score__c,');
  });

  it('stops when the anonymizer fails, no class made', async () => {
    const reads: ForgeExecutorDeps = {
      ...caseOrg(),
      anonymize: () => {
        throw new Error('the anonymizer failed');
      },
    };
    const outcome = await classOf(reads).catch((err: unknown) => err);
    if (outcome instanceof Error) expect(outcome.message).toContain('the anonymizer failed');
    else expect(outcome).toMatchObject({ ok: false });
  });

  it('refuses a clone that holds back the record itself, and says why', async () => {
    const reads = caseOrg();
    reads.isObjectCreatable = async (_org, object) => object !== 'Case';
    const result = await classOf(reads);
    expect(result).toMatchObject({
      ok: false,
      code: 'APEX_RECORD_NOT_CREATED',
      message: expect.stringContaining('(Object is not createable on target org)'),
    });
  });

  it('says a record that is not there makes no class', async () => {
    const reads = caseOrg();
    reads.queryRecords = async () => [];
    expect(await classOf(reads)).toMatchObject({
      ok: false,
      code: 'NO_ROOTS',
      message: expect.stringContaining('there is nothing to clone'),
    });
  });

  it('names an object the org takes no new record of, and the lookup to it', async () => {
    const reads = caseOrg();
    reads.isObjectCreatable = async (_org, object) => object !== 'Contact';
    const result = written(await classOf(reads));
    expect(result.cls).not.toContain('new Contact(');
    expect(result.notCreated).toEqual([{ objectApiName: 'Contact', why: 'notRead' }]);
    expect(result.cls).toContain('// Not created: Contact, not read, or not taken by the org.');
    expect(result.leftOut).toContainEqual({
      objectApiName: 'Case',
      field: 'ContactId',
      records: 1,
      why: 'orgRecord',
    });
    // Its name is looked for all the same.
    for (const value of PERSONAL) expect(result.cls).not.toContain(value);
  });
});

describe('the Apex test class of an account of an org', () => {
  const CONTACTS = [1, 2, 3, 4].map((n) => ({
    Id: id('003', n),
    LastName: `Person${n}`,
    AccountId: ACCOUNT,
  }));

  /** An account and four contacts, read as the statement's order and limit ask. */
  function accountOfFour(): ForgeExecutorDeps {
    const reads = caseOrg();
    const { queryRecords } = reads;
    reads.queryRecords = async (org, soql) => {
      if (!/\bFROM Contact\b/.test(soql)) return queryRecords(org, soql);
      const after = /Id > '(\w+)'/.exec(soql)?.[1] ?? '';
      const limit = Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? CONTACTS.length);
      return CONTACTS.filter((row) => row.Id > after)
        .slice(0, limit)
        .map((row) => ({ ...row }));
    };
    return reads;
  }
  const graph: ForgeGraph = {
    ...CASE_GRAPH,
    nodes: [
      { ...CASE_GRAPH.nodes[1], level: 0 },
      { ...CASE_GRAPH.nodes[2], recordCount: CONTACTS.length },
    ],
    edges: [CASE_GRAPH.edges[2]],
  };

  it('says the objects whose read stopped at the records asked for of each', async () => {
    const config = { recordId: ACCOUNT, maxRecordsPerObject: 2 };
    const result = written(await classOf(accountOfFour(), { graph, config }));
    expect(result.objects).toContainEqual({ objectApiName: 'Contact', records: 2 });
    expect(result.notCreated).toEqual([{ objectApiName: 'Contact', why: 'capped', most: 2 }]);
    expect(result.cls).toContain(
      '// Not all created: Contact, read up to the 2 record(s) asked for of each object.',
    );
  });

  it('says none when every record was read', async () => {
    const config = { recordId: ACCOUNT, maxRecordsPerObject: 4 };
    const result = written(await classOf(accountOfFour(), { graph, config }));
    expect(result.objects).toContainEqual({ objectApiName: 'Contact', records: 4 });
    expect(result.notCreated).toEqual([]);
    expect(result.cls).not.toMatch(/Not (?:all )?created|stopped looking/);
  });

  it('says an object whose read stopped at its bound', async () => {
    const reads = accountOfFour();
    const { queryRecords } = reads;
    reads.queryRecords = async (org, soql, onTruncated) => {
      if (/\bFROM Contact\b/.test(soql)) onTruncated?.();
      return queryRecords(org, soql, onTruncated);
    };
    const result = written(await classOf(reads, { graph, config: { recordId: ACCOUNT } }));
    expect(result.notCreated).toEqual([{ objectApiName: 'Contact', why: 'truncated' }]);
    expect(result.cls).toContain('// Not all created: Contact, whose read stopped before its last');
  });

  it('says a clone whose discovery stopped before the last object', async () => {
    const result = written(
      await classOf(accountOfFour(), {
        graph: { ...graph, truncated: true },
        config: { recordId: ACCOUNT },
      }),
    );
    expect(result.moreObjects).toBe(true);
    expect(result.cls).toContain('// The clone stopped at 2 objects, others related');
  });
});

describe('the Apex test class of an opportunity of an org', () => {
  const OPPORTUNITY = id('006', 1);
  const BOOK = id('01s', 1);
  const STANDARD_BOOK = id('01s', 2);
  const RECORD_TYPE = id('012', 5);
  const fields: Record<string, FieldInfo[]> = {
    Opportunity: [
      field('Id', { type: 'id' }),
      field('Name', { nillable: false }),
      field('StageName', { type: 'picklist', nillable: false, picklistValues: ['Prospecting'] }),
      field('CloseDate', { type: 'date', nillable: false }),
      lookup('RecordTypeId', 'RecordType'),
      lookup('Pricebook2Id', 'Pricebook2'),
      lookup('OwnerId', 'User', { nillable: false, defaultedOnCreate: true }),
    ],
    OpportunityTeamMember: [
      field('Id', { type: 'id' }),
      lookup('OpportunityId', 'Opportunity', { nillable: false }),
      lookup('UserId', 'User', { nillable: false }),
      field('TeamMemberRole', { type: 'picklist', picklistValues: ['Sales Rep'] }),
    ],
    OpportunityLineItem: [
      field('Id', { type: 'id' }),
      field('Quantity', { type: 'double', nillable: false }),
      field('UnitPrice', { type: 'currency' }),
      lookup('OpportunityId', 'Opportunity', { nillable: false }),
      lookup('PricebookEntryId', 'PricebookEntry'),
    ],
    Pricebook2: [
      field('Id', { type: 'id' }),
      field('Name', { nillable: false }),
      field('IsActive', { type: 'boolean' }),
      field('IsStandard', { type: 'boolean', createable: false }),
    ],
    Product2: [
      field('Id', { type: 'id' }),
      field('Name', { nillable: false }),
      field('IsActive', { type: 'boolean' }),
    ],
    PricebookEntry: [
      field('Id', { type: 'id' }),
      lookup('Pricebook2Id', 'Pricebook2', { nillable: false }),
      lookup('Product2Id', 'Product2', { nillable: false }),
      field('UnitPrice', { type: 'currency', nillable: false }),
      field('IsActive', { type: 'boolean' }),
    ],
  };
  const table: Record<string, Record<string, unknown>[]> = {
    Opportunity: [
      {
        Id: OPPORTUNITY,
        Name: 'Boiler renewal',
        StageName: 'Prospecting',
        CloseDate: '2027-01-31',
        RecordTypeId: RECORD_TYPE,
        Pricebook2Id: BOOK,
        OwnerId: OWNER,
      },
    ],
    // The owner's, which the platform writes with the opportunity, and two others.
    OpportunityTeamMember: [OWNER, id('005', 2), id('005', 3)].map((user, n) => ({
      Id: id('01q', n + 1),
      OpportunityId: OPPORTUNITY,
      UserId: user,
      TeamMemberRole: n === 0 ? 'Opportunity Owner' : 'Sales Rep',
    })),
    User: [1, 2, 3].map((n) => ({ Id: id('005', n), IsActive: true })),
    OpportunityLineItem: [1, 2].map((n) => ({
      Id: id('00k', n),
      Quantity: n,
      UnitPrice: 10,
      OpportunityId: OPPORTUNITY,
      PricebookEntryId: id('01u', 1),
    })),
    Pricebook2: [
      { Id: BOOK, Name: 'Trade', IsActive: true, IsStandard: false },
      { Id: STANDARD_BOOK, Name: 'Standard', IsActive: true, IsStandard: true },
    ],
    Product2: [{ Id: id('01t', 1), Name: 'Boiler', IsActive: true }],
    PricebookEntry: [BOOK, STANDARD_BOOK].map((book, n) => ({
      Id: id('01u', n + 1),
      Pricebook2Id: book,
      Product2Id: id('01t', 1),
      UnitPrice: 10,
      IsActive: true,
    })),
    RecordType: [
      {
        Id: RECORD_TYPE,
        SobjectType: 'Opportunity',
        DeveloperName: 'Trade_Deal',
        NamespacePrefix: null,
      },
    ],
  };

  /** The rows of the object asked that a condition of the statement names. */
  const rowsOf = (soql: string): Record<string, unknown>[] => {
    const rows = table[/\bFROM\s+(\w+)/i.exec(soql)?.[1] ?? ''] ?? [];
    if (/IsStandard = true/.test(soql)) return rows.filter((row) => row['IsStandard'] === true);
    const named = [...soql.matchAll(/(\w+) (?:IN|=) \(?((?:'[^']*'(?:, ?)?)+)/g)];
    if (named.length === 0) return rows;
    return rows.filter((row) =>
      named.some(([, name, values]) => values.includes(String(row[name] ?? '-').slice(0, 15))),
    );
  };

  const orgOfTheDeal = (): ForgeExecutorDeps => ({
    ...caseOrg(),
    describeFields: async (_org, object) => fields[object] ?? [],
    queryRecords: async (_org, soql) => rowsOf(soql).map((row) => ({ ...row })),
    describeObject: async (_org, object) => ({
      keyPrefix: String(table[object]?.[0]?.['Id'] ?? '').slice(0, 3) || null,
      recordTypes: [],
    }),
  });
  const nodeOf = (objectApiName: string, level: number): ForgeGraphNode => ({
    ...CASE_GRAPH.nodes[0],
    objectApiName,
    level,
    piiFields: [],
    anonymizeFields: [],
    fieldCount: fields[objectApiName].length,
  });

  it('creates one member of its sales team, the user who runs the test standing for each', async () => {
    const graph: ForgeGraph = {
      ...CASE_GRAPH,
      nodes: [nodeOf('Opportunity', 0), nodeOf('OpportunityTeamMember', 1)],
      edges: [
        {
          sourceObject: 'Opportunity',
          targetObject: 'OpportunityTeamMember',
          relationshipName: 'OpportunityTeamMembers',
          type: 'master-detail',
        },
      ],
    };
    const result = written(
      await classOf(orgOfTheDeal(), { graph, config: { recordId: OPPORTUNITY } }),
    );
    expect(result.cls.match(/new OpportunityTeamMember\(/g)).toHaveLength(1);
    expect(result.cls).toContain('[SELECT COUNT() FROM OpportunityTeamMember] >= 1,');
    expect(result.notCreated).toContainEqual({
      objectApiName: 'OpportunityTeamMember',
      records: 1,
      why: 'sameUser',
    });
  });

  /** The deal, its lines and its price book: the prices and the products are met as they are read. */
  const DEAL_GRAPH: ForgeGraph = {
    ...CASE_GRAPH,
    nodes: [nodeOf('Opportunity', 0), nodeOf('OpportunityLineItem', 1), nodeOf('Pricebook2', 1)],
    edges: [
      {
        sourceObject: 'Opportunity',
        targetObject: 'OpportunityLineItem',
        relationshipName: 'OpportunityLineItems',
        type: 'master-detail',
      },
      {
        sourceObject: 'Pricebook2',
        targetObject: 'Opportunity',
        relationshipName: 'Opportunities',
        type: 'lookup',
      },
    ],
  };

  it('creates the products and prices its line items name, on the price book of a test', async () => {
    const reads = orgOfTheDeal();
    const result = written(
      await classOf(reads, { graph: DEAL_GRAPH, config: { recordId: OPPORTUNITY } }),
    );
    expect(result.objects.map((o) => `${o.records} ${o.objectApiName}`)).toEqual([
      '1 Pricebook2',
      '1 Product2',
      '1 Opportunity',
      '2 PricebookEntry',
      '2 OpportunityLineItem',
    ]);
    expect(result.leftOut).toEqual([
      { objectApiName: 'Opportunity', field: 'OwnerId', records: 1, why: 'user' },
    ]);
    // Met as the records were read, the org was asked of them then.
    expect(result.judgedByName).toEqual([]);
    expect(result.cls).toContain("getRecordTypeInfosByDeveloperName().get('Trade_Deal')");
    // The standard price first: the platform takes no other without it.
    const standard = result.cls.indexOf('Pricebook2Id = Test.getStandardPricebookId()');
    expect(standard).toBeGreaterThan(0);
    expect(result.cls.indexOf('insert pricebookEntry1;')).toBeGreaterThan(standard);
    expect(result.cls.indexOf('PricebookEntry pricebookEntry2')).toBeGreaterThan(
      result.cls.indexOf('insert pricebookEntry1;'),
    );
    expect(result.cls).toContain('PricebookEntryId = pricebookEntry2.Id');
    for (const rows of Object.values(table)) {
      for (const row of rows) expect(result.cls).not.toContain(String(row['Id']).slice(0, 15));
    }
  });

  describe('of the products and prices met only as the records are read', () => {
    const INVENTOR = 'Zelda Quartz';
    const MET = ['PricebookEntry', 'Product2'];
    const DENIED = 'INSUFFICIENT_ACCESS: View Setup and Configuration';

    /** The org whose product names its inventor, in a field its name says nothing of. */
    const orgOfTheInventor = (): ForgeExecutorDeps => {
      const org = orgOfTheDeal();
      return {
        ...org,
        describeFields: async (orgId, object) => [
          ...(await org.describeFields(orgId, object)),
          ...(object === 'Product2' ? [field('Origin_Note__c')] : []),
        ],
        queryRecords: async (orgId, soql) =>
          (await org.queryRecords(orgId, soql)).map((row) =>
            soql.includes('FROM Product2') ? { ...row, Origin_Note__c: INVENTOR } : row,
          ),
      };
    };
    const deal = (more: Parameters<typeof classOf>[1]): ReturnType<typeof classOf> =>
      classOf(orgOfTheInventor(), {
        graph: DEAL_GRAPH,
        config: { recordId: OPPORTUNITY },
        ...more,
      });
    const refusing = (...objects: string[]): GraphDiscoveryService =>
      discoveryWhere((asked) => ({
        objects: [],
        requests: 1,
        refused: asked
          .filter((objectApiName) => objects.includes(objectApiName))
          .map((objectApiName) => ({ objectApiName, message: DENIED })),
      }));

    it('asks the org how it classifies them, once, and anonymizes the field it designates', async () => {
      const discovery = discoveryWhere((asked) => ({
        objects: asked.includes('Product2')
          ? [
              {
                objectApiName: 'Product2',
                fields: { Origin_Note__c: { classification: 'PII', complianceGroups: ['GDPR'] } },
              },
            ]
          : [],
        requests: 1,
        refused: [],
      }));
      const onClassified = vi.fn();
      const result = written(await deal({ discovery, deps: { onClassified } }));

      const asked = vi.mocked(discovery.readClassification).mock.calls;
      expect(asked.map(([org, objects, mode]) => [org, [...objects].sort(), mode])).toEqual([
        ['dev', MET, 'everything'],
      ]);
      expect(onClassified).toHaveBeenCalledTimes(1);
      expect(result.cls).not.toContain(INVENTOR);
      expect(result.leftOut).toContainEqual({
        objectApiName: 'Product2',
        field: 'Origin_Note__c',
        records: 1,
        why: 'personal',
      });
      expect(result.judgedByName).toEqual([]);
    });

    it('writes no class while the org does not say it of one, its name and the answer given', async () => {
      const result = await deal({ discovery: refusing('Product2') });
      expect(result).toMatchObject({ ok: false, code: 'CLASSIFICATION_UNREAD' });
      const message = result.ok ? '' : result.message;
      expect(message).toContain('Product2');
      expect(message).toContain(DENIED);
      expect(message).toContain('--accept-unread-classification Product2');
      expect(message).toContain('No class was written.');
      expect(message).not.toContain('PricebookEntry');
    });

    it('writes the class of one accepted by name, and names it alone as told by its fields names', async () => {
      const result = written(
        await deal({ discovery: refusing('Product2'), accepted: ['product2'] }),
      );
      expect(result.cls).toContain(INVENTOR);
      expect(result.judgedByName).toEqual(['Product2']);
      expect(result.cls).toContain('// Personal fields told by their names alone: Product2.');
    });

    it('asks where someone is there to answer, and ends on what they said', async () => {
      const unread = [{ objectApiName: 'Product2', message: DENIED }];
      const yes = vi.fn(async () => undefined);
      const taken = await deal({ discovery: refusing('Product2'), deps: { askUnread: yes } });
      expect(yes.mock.calls).toEqual([[unread]]);
      expect(written(taken).judgedByName).toEqual(['Product2']);

      const no = { ok: false, code: 'WRITE_DECLINED', message: 'Declined.' } as const;
      const declined = await deal({
        discovery: refusing('Product2'),
        deps: { askUnread: async () => no },
      });
      expect(declined).toEqual(no);
    });

    it('names them all where the session reads no classification', async () => {
      const result = written(await deal({ classification: null }));
      expect(result.judgedByName).toEqual([
        'Opportunity',
        'OpportunityLineItem',
        'Pricebook2',
        'PricebookEntry',
        'Product2',
      ]);
    });
  });
});

describe('the Apex test class of an email of an org', () => {
  const EMAIL = id('02s', 1);
  const SENDER = 'help@example.com';
  const fields: FieldInfo[] = [
    field('Id', { type: 'id' }),
    field('Subject'),
    field('FromAddress', { type: 'email', length: 1000 }),
    field('ValidatedFromAddress', {
      type: 'picklist',
      restrictedPicklist: true,
      picklistValues: [SENDER],
    }),
  ];

  it('leaves the copy of the sender to the org, and names no field it goes without', async () => {
    const reads: ForgeExecutorDeps = {
      ...caseOrg(),
      describeFields: async () => fields,
      queryRecords: async (_org, soql) =>
        soql.includes('FROM EmailMessage')
          ? [{ Id: EMAIL, Subject: 'Offer', FromAddress: SENDER, ValidatedFromAddress: SENDER }]
          : [],
      describeObject: async () => ({ keyPrefix: '02s', recordTypes: [] }),
    };
    const graph: ForgeGraph = {
      ...CASE_GRAPH,
      nodes: [
        {
          ...CASE_GRAPH.nodes[0],
          objectApiName: 'EmailMessage',
          piiFields: ['FromAddress', 'ValidatedFromAddress'],
          anonymizeFields: ['FromAddress', 'ValidatedFromAddress'],
          fieldCount: fields.length,
        },
      ],
      edges: [],
    };

    const result = written(await classOf(reads, { graph, config: { recordId: EMAIL } }));

    expect(result.cls).toContain('new EmailMessage(');
    expect(result.cls).toContain('FromAddress = ');
    expect(result.cls).not.toContain('ValidatedFromAddress');
    expect(result.cls).not.toContain(SENDER);
    expect(result.leftOut).toEqual([]);
  });
});

describe('the clone a class is made of', () => {
  it('anonymizes every personal field, from and for the one org, and takes the fields the org classifies', async () => {
    const discover = vi.fn(async () => CASE_GRAPH);
    const readClassification = vi.fn(async () => ({
      objects: [
        {
          objectApiName: 'Case',
          fields: { Subject: { classification: 'PII', complianceGroups: ['GDPR'] } },
        },
      ],
      requests: 1,
      refused: [],
    }));
    const plan = await planRecordAsApex(
      {
        discovery: { discover, readClassification } as unknown as GraphDiscoveryService,
      },
      { orgId: 'dev', recordId: CASE, depth: 'direct', maxRecordsPerObject: 5 },
    );
    expect(plan.config).toMatchObject({
      sourceOrgId: 'dev',
      targetOrgId: 'dev',
      recordId: CASE,
      anonymizePII: true,
      anonymizationMode: 'everything',
      maxRecordsPerObject: 5,
    });
    expect(plan.defaultClassName).toBe('CaseTestSetup');
    expect(plan.graph.nodes[0].anonymizeFields).toContain('Subject');
  });

  it('names the objects the org refused to say it of, but for those accepted by name', async () => {
    const refused = [
      { objectApiName: 'Case', message: 'INSUFFICIENT_ACCESS' },
      { objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' },
    ];
    const discovery = {
      discover: async () => CASE_GRAPH,
      readClassification: async () => ({ objects: [], requests: 1, refused }),
    } as unknown as GraphDiscoveryService;
    const planned = (acceptUnreadClassification?: string[]) =>
      planRecordAsApex(
        { discovery },
        {
          orgId: 'dev',
          recordId: CASE,
          depth: 'direct',
          ...(acceptUnreadClassification ? { acceptUnreadClassification } : {}),
        },
      );
    expect((await planned()).unread).toEqual(refused);
    expect((await planned(['case'])).unread).toEqual([refused[1]]);
    // Kept with the plan: the objects met as the records are read are held to them too.
    expect((await planned(['case'])).accepted).toEqual(['case']);
    expect(await planned(['Contact', 'Case'])).not.toHaveProperty('unread');
  });
});
