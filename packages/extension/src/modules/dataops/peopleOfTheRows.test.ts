import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import { AnonymizationEngine } from './AnonymizationEngine.js';
import type { RuleOnItsField } from './fieldTakes.js';
import { PeopleOfTheRows, textsFirst, type MaskedObject } from './peopleOfTheRows.js';

type Row = Record<string, unknown>;

const REMI = '003000000000001AAA';
const DEAN = '003000000000002AAA';
const WILL = '003000000000003AAA';
const HOPE = '003000000000004AAA';
const LEAD = '00Q000000000001AAA';

const rule = (
  objectApiName: string,
  fieldApiName: string,
  method: DataOpsAnonymizationRule['method'],
): DataOpsAnonymizationRule => ({ objectApiName, fieldApiName, method, config: {} });

/** What a run masks of an object, by its rules. */
const maskedBy = (rules: DataOpsAnonymizationRule[]) => (): Promise<MaskedObject> =>
  Promise.resolve({
    rules,
    select: ['Id', ...rules.map((r) => r.fieldApiName)].join(', '),
    rulesOf: () => rules,
    lengths: new Map(),
  });

const PERSON = (objectApiName: string): DataOpsAnonymizationRule[] => [
  rule(objectApiName, 'FirstName', 'fake'),
  rule(objectApiName, 'LastName', 'fake'),
];
const TEXT = [rule('Case', 'Subject', 'redact')];

/** An org of contacts, a lead and cases, and the statements it was sent. */
function orgOf(
  cases: Row[],
  refuse?: RegExp,
  refusal = (): Error => new Error('INSUFFICIENT_ACCESS: no'),
) {
  const soql: string[] = [];
  const rows: Record<string, Row[]> = {
    Contact: [
      { Id: REMI, FirstName: 'Rémi', LastName: 'Roy' },
      { Id: DEAN, FirstName: 'Dean', LastName: 'Martinez' },
      { Id: WILL, FirstName: 'Will', LastName: 'Müller' },
      { Id: HOPE, FirstName: 'Hope', LastName: 'de la Tour' },
    ],
    Lead: [{ Id: LEAD, FirstName: 'Ama', LastName: 'Mensah' }],
    Case: cases,
  };
  const query = vi.fn(async (statement: string) => {
    soql.push(statement);
    if (refuse?.test(statement)) throw refusal();
    const objectApiName = /FROM (\w+)/.exec(statement)?.[1] ?? '';
    const ids = [...statement.matchAll(/'(\w{18})'/g)].map((match) => match[1]);
    const records = (rows[objectApiName] ?? []).filter((row) => ids.includes(String(row.Id)));
    return { totalSize: records.length, records, done: true };
  });
  return { soql, rows, conn: { query, queryMore: vi.fn() } };
}

const DESCRIBED: Record<string, { fields: Array<{ name: string; referenceTo?: string[] }> }> = {
  Contact: {
    fields: [
      { name: 'FirstName' },
      { name: 'LastName' },
      { name: 'Description' },
      { name: 'ReportsToId', referenceTo: ['Contact'] },
    ],
  },
  Lead: { fields: [] },
  Case: {
    fields: [
      { name: 'Subject' },
      { name: 'ContactId', referenceTo: ['Contact'] },
      { name: 'Met__c', referenceTo: ['Lead', 'Contact'] },
      { name: 'AccountId', referenceTo: ['Account'] },
      { name: 'Patient__c', referenceTo: ['Patient__c'] },
    ],
  },
  Patient__c: { fields: [] },
};
Object.assign(DESCRIBED, {
  Task: { fields: [{ name: 'WhoId', referenceTo: ['Contact'] }] },
  Account: { fields: [{ name: 'OwnerId', referenceTo: ['User'] }] },
});
const PREFIX: Record<string, string> = {
  Contact: '003',
  Lead: '00Q',
  Case: '500',
  Patient__c: 'a01',
};

/** The people of a run over that org, with the names it writes over theirs. */
function peopleOf(
  org: ReturnType<typeof orgOf>,
  objects: ReadonlyArray<{
    objectApiName: string;
    where?: string;
    rules: DataOpsAnonymizationRule[];
  }>,
  halted = (): boolean => false,
  everyone = false,
) {
  const engine = new AnonymizationEngine(undefined, 'the key of a run');
  const log = vi.fn();
  const asked = vi.fn();
  const people = new PeopleOfTheRows({
    objects: objects.map(({ rules, ...object }) => ({ ...object, masked: maskedBy(rules) })),
    describe: async (name) => ({ ...DESCRIBED[name]!, keyPrefix: PREFIX[name] }),
    conn: org.conn as never,
    engine,
    ...(everyone ? { automatic: {} } : {}),
    about: 'run-1',
    log,
    asked,
    halted,
  });
  /** What a row's text is masked to. */
  const subjects = async (rows: Row[], object = 'Case', rules = TEXT): Promise<unknown[]> => {
    const around = await people.of(object, rows, () => rules);
    return rows.map(
      (row) =>
        engine.anonymize([row], rules, undefined, around!(row))[0]![rules.at(-1)!.fieldApiName],
    );
  };
  const nameOf = (id: string, FirstName: string, LastName: string): Row =>
    engine.anonymize([{ Id: id, FirstName, LastName }], PERSON('Contact'))[0]!;
  return { people, subjects, nameOf, engine, log, asked };
}

const CASES = [
  { objectApiName: 'Case', rules: TEXT },
  { objectApiName: 'Contact', rules: PERSON('Contact') },
  { objectApiName: 'Lead', rules: PERSON('Lead') },
];

const caseOf = (n: number, Subject: string, lookups: Row = {}): Row => ({
  Id: `50000000000000${n}AAA`,
  Subject,
  ContactId: null,
  Met__c: null,
  ...lookups,
});

/** The rows as the masking reads them: its fields alone, no lookup. */
const readOf = (rows: readonly Row[]): Row[] => rows.map(({ Id, Subject }) => ({ Id, Subject }));

describe('PeopleOfTheRows', () => {
  it('takes out of a record’s text the names of whoever it points at, as the run writes them on their record', async () => {
    const cases = [
      caseOf(1, 'Rémi a appelé, voir ROY Remi', { ContactId: REMI }),
      caseOf(2, 'Dean of Students; Dean called about Rémi', { ContactId: DEAN }),
      caseOf(3, 'Rappeler Rémi demain'),
      caseOf(4, 'Lunch with Ama', { Met__c: LEAD }),
    ];
    const org = orgOf(cases);
    const { subjects, nameOf } = peopleOf(org, CASES);

    const written = await subjects(readOf(cases));

    const remi = nameOf(REMI, 'Rémi', 'Roy');
    const dean = nameOf(DEAN, 'Dean', 'Martinez');
    const ama = nameOf(LEAD, 'Ama', 'Mensah');
    expect(written).toEqual([
      `${String(remi.FirstName)} a appelé, voir ${String(remi.LastName)} ${String(remi.FirstName)}`,
      // On Dean's own case, a title stays, and so does the first name of someone else.
      `Dean of Students; ${String(dean.FirstName)} called about Rémi`,
      'Rappeler Rémi demain',
      `Lunch with ${String(ama.FirstName)}`,
    ]);
    // The lookups at the people of the run alone, then each object's people by their ids.
    expect(org.soql).toEqual([
      `SELECT Id, ContactId, Met__c FROM Case WHERE Id IN (${cases.map((c) => `'${String(c.Id)}'`).join(', ')})`,
      `SELECT Id, FirstName, LastName FROM Contact WHERE Id IN ('${REMI}', '${DEAN}')`,
      `SELECT Id, FirstName, LastName FROM Lead WHERE Id IN ('${LEAD}')`,
    ]);
  });

  it('takes out the name of someone whose first name is a verb, however it is typed, of whoever a text of the page names', async () => {
    const cases = [
      caseOf(1, 'will müller called: MULLER Will will call back', { ContactId: WILL }),
      caseOf(2, 'DE LA TOUR, hope: refund, she will call', { ContactId: HOPE }),
      // About Hope, and naming Will.
      caseOf(3, 'Seen with will müller', { ContactId: HOPE }),
    ];
    const run = peopleOf(orgOf(cases), CASES);

    const will = run.nameOf(WILL, 'Will', 'Müller');
    const hope = run.nameOf(HOPE, 'Hope', 'de la Tour');
    expect(await run.subjects(readOf(cases))).toEqual([
      `${will.FirstName} ${will.LastName} called: ${will.LastName} ${will.FirstName} will call back`,
      `${hope.LastName}, ${hope.FirstName}: refund, she will call`,
      `Seen with ${will.FirstName} ${will.LastName}`,
    ]);
  });

  it('names in a text whoever the run writes on their record, once the engine forgot them or in the engine of a resume', async () => {
    const cases = [caseOf(1, 'Rémi a appelé', { ContactId: REMI })];
    const { subjects, engine } = peopleOf(orgOf(cases), CASES);
    const [written] = await subjects(readOf(cases));

    const contact = [{ Id: REMI, FirstName: 'Rémi', LastName: 'Roy' }];
    const resume = new AnonymizationEngine(undefined, 'another key');
    expect(resume.continueFrom(engine.namesGiven())).toBe(true);
    engine.forgetRecords();
    for (const each of [engine, resume]) {
      const [masked] = each.anonymize(contact, PERSON('Contact'));
      expect(written).toBe(`${String(masked!.FirstName)} a appelé`);
    }
  });

  it('reads each person once, and nothing for rows without a text', async () => {
    const cases = [caseOf(1, 'Rémi a appelé', { ContactId: REMI }), caseOf(2, '')];
    const org = orgOf(cases);
    const { subjects, people, asked } = peopleOf(org, CASES);

    await subjects(readOf(cases));
    await subjects(readOf(cases));
    await subjects([{ Id: caseOf(2, '').Id, Subject: null }]);

    expect(org.soql.filter((soql) => soql.includes('FROM Contact'))).toHaveLength(1);
    expect(org.soql.filter((soql) => soql.includes('FROM Case'))).toHaveLength(2);
    expect(org.soql[0]).not.toContain(String(cases[1]!.Id));
    expect(asked).toHaveBeenCalledTimes(3);
    // No text to redact: nothing is read at all.
    const mask = [rule('Case', 'Subject', 'mask')];
    const around = await people.of('Case', readOf(cases), () => mask);
    expect(around!(cases[0]!)).toBeUndefined();
    expect(org.soql).toHaveLength(3);
  });

  it('says the most requests two hundred rows take: their lookups, then what each may point at', async () => {
    const org = orgOf([]);
    const run = [
      ...CASES,
      { objectApiName: 'Task', rules: [rule('Task', 'Status', 'mask')] },
      { objectApiName: 'Account', rules: [rule('Account', 'Description', 'redact')] },
    ];
    const { people } = peopleOf(org, run);
    // ContactId at a contact, Met__c at a lead or a contact: three objects read at most.
    expect(await people.readsPerBatch('Case')).toBe(1 + 3);
    // No text, no lookup at a person, or no object of the run.
    for (const none of ['Lead', 'Task', 'Account', 'Opportunity']) {
      expect(await people.readsPerBatch(none)).toBe(0);
    }
    expect(await peopleOf(org, [CASES[0]!]).people.readsPerBatch('Case')).toBe(0);
    expect(org.soql).toEqual([]);
  });

  it('counts the call the texts go in apart, of an object whose changes the org posts in the feed', async () => {
    const followed = {
      feedEnabled: true,
      childRelationships: [{ relationshipName: 'Feeds', childSObject: 'CaseFeed' }],
    };
    Object.assign(DESCRIBED.Case!, followed);
    try {
      expect(await peopleOf(orgOf([]), CASES).people.readsPerBatch('Case')).toBe(1 + 3 + 1);
      expect(await peopleOf(orgOf([]), [CASES[0]!]).people.readsPerBatch('Case')).toBe(1);
      // Of an object no text of which is redacted, every value goes in one call.
      const masked = [{ objectApiName: 'Case', rules: [rule('Case', 'Subject', 'mask')] }];
      expect(await peopleOf(orgOf([]), masked).people.readsPerBatch('Case')).toBe(0);
    } finally {
      for (const key of Object.keys(followed)) delete (DESCRIBED.Case as Row)[key];
    }
  });

  it('asks for no one the run leaves as they are: by its filter, or a template that masks no name', async () => {
    const cases = [caseOf(1, 'Rémi a appelé', { ContactId: REMI })];
    const filtered = orgOf(cases);
    const run = peopleOf(filtered, [
      CASES[0]!,
      {
        objectApiName: 'Contact',
        where: "Email != null OR LastName = 'Roy'",
        rules: PERSON('Contact'),
      },
    ]);
    await run.subjects(readOf(cases));
    expect(filtered.soql[1]).toBe(
      "SELECT Id, FirstName, LastName FROM Contact WHERE (Email != null OR LastName = 'Roy') " +
        `AND Id IN ('${REMI}')`,
    );

    const org = orgOf(cases);
    const { subjects } = peopleOf(org, [
      CASES[0]!,
      { objectApiName: 'Contact', rules: [rule('Contact', 'FirstName', 'fake')] },
    ]);
    expect(await subjects(readOf(cases))).toEqual(['Rémi a appelé']);
    expect(org.soql).toEqual([]);
  });

  it('takes the last name alone out of the texts about its person, and after a civility out of any', async () => {
    const cases = [
      caseOf(1, 'Mme Müller signale un colis perdu', { ContactId: WILL }),
      caseOf(2, 'Colis perdu, rappeler Müller', { ContactId: WILL }),
      caseOf(3, 'Vu avec M. Müller', { ContactId: DEAN }),
      caseOf(4, 'Colis perdu, rue Müller', { ContactId: DEAN }),
      caseOf(5, 'Vu avec Tor Müller', { ContactId: WILL }),
    ];
    const { subjects, nameOf } = peopleOf(orgOf(cases), CASES);
    const last = String(nameOf(WILL, 'Will', 'Müller').LastName);
    expect(await subjects(readOf(cases))).toEqual([
      `Mme ${last} signale un colis perdu`,
      `Colis perdu, rappeler ${last}`,
      `Vu avec M. ${last}`,
      'Colis perdu, rue Müller',
      `Vu avec [REDACTED] ${last}`,
    ]);
  });

  it('takes it out where the template masks the last name alone, the first name kept as the run keeps it', async () => {
    const cases = [
      caseOf(1, 'Rémi Lindqvist a appelé, rappeler Lindqvist', { ContactId: REMI }),
      caseOf(2, 'Rappeler Rémi', { ContactId: REMI }),
    ];
    const org = orgOf(cases);
    const lastAlone = [rule('Contact', 'LastName', 'constant')];
    lastAlone[0]!.config = { constantValue: 'Ashfield' };
    const { subjects } = peopleOf(org, [CASES[0]!, { objectApiName: 'Contact', rules: lastAlone }]);
    org.rows.Contact![0]!.LastName = 'Lindqvist';
    DESCRIBED.Contact!.fields.push({ name: 'FirstName' });
    try {
      expect(await subjects(readOf(cases))).toEqual([
        'Rémi Ashfield a appelé, rappeler Ashfield',
        'Rappeler Rémi',
      ]);
      expect(org.soql[1]).toMatch(/^SELECT Id, LastName, FirstName FROM Contact /);
    } finally {
      DESCRIBED.Contact!.fields.pop();
    }
  });

  it('keeps the name of nobody a record points at in a run that masks the recognized personal fields, masked or not', async () => {
    const cases = [
      caseOf(1, 'Rémi Roy appelle, et Rémi insiste', { ContactId: REMI }),
      caseOf(2, 'Vu avec Rémi Roy et Dean Martinez', { ContactId: DEAN }),
    ];
    // The contacts are none of its objects, or all but one of them past its filter.
    for (const objects of [
      [{ objectApiName: 'Case', rules: TEXT }],
      [
        { objectApiName: 'Case', rules: TEXT },
        { objectApiName: 'Contact', where: `Id = '${DEAN}'`, rules: PERSON('Contact') },
      ],
    ]) {
      const org = orgOf(cases);
      const run = peopleOf(org, objects, undefined, true);
      const written = await run.subjects(readOf(cases));
      const remi = run.nameOf(REMI, 'Rémi', 'Roy');
      const dean = run.nameOf(DEAN, 'Dean', 'Martinez');

      expect(written).toEqual([
        `${remi.FirstName} ${remi.LastName} appelle, et ${remi.FirstName} insiste`,
        `Vu avec ${remi.FirstName} ${remi.LastName} et ${dean.FirstName} ${dean.LastName}`,
      ]);
      expect(run.people.notRead).toEqual([]);
      // No more than it said two hundred rows take.
      expect(org.soql.length).toBeLessThanOrEqual(await run.people.readsPerBatch('Case'));
    }
  });

  it('takes out, in a run that masks the recognized personal fields, whoever an admin’s object names by its Name', async () => {
    const PATIENT = 'a01000000000001AAA';
    const NAME: RuleOnItsField[] = [
      { ...rule('Patient__c', 'Name', 'fake'), takes: { type: 'string' }, namePart: 'wholeName' },
      { ...rule('Patient__c', 'DOB__c', 'nullify'), takes: { type: 'date' } },
    ];
    const cases = [caseOf(1, 'Vu avec Marie Durand', { Patient__c: PATIENT })];
    const named = async (everyone: boolean): Promise<unknown[]> => {
      const org = orgOf(cases);
      org.rows['Patient__c'] = [{ Id: PATIENT, Name: 'Marie Durand', DOB__c: '1984-02-09' }];
      const { subjects } = peopleOf(
        org,
        [
          { objectApiName: 'Case', rules: TEXT },
          { objectApiName: 'Patient__c', rules: NAME },
        ],
        undefined,
        everyone,
      );
      return subjects(readOf(cases));
    };

    const [written] = await named(true);
    expect(written).toMatch(/^Vu avec \S+ \S+$/);
    expect(written).not.toMatch(/Marie|Durand/);
    // Under rules someone wrote, a Name is what they say it is.
    expect(await named(false)).toEqual(['Vu avec Marie Durand']);
  });

  it('writes the name a contact gave on their case as the one on their record, a case without a text among them', async () => {
    const sender = [rule('Case', 'Subject', 'redact'), rule('Case', 'SuppliedName', 'fake')];
    const objects = [
      { objectApiName: 'Case', rules: sender },
      { objectApiName: 'Contact', rules: PERSON('Contact') },
    ];
    const rows = [
      { ...caseOf(1, '', { ContactId: REMI }), SuppliedName: 'Rémi Roy' },
      { ...caseOf(2, 'Lamp', { ContactId: REMI }), SuppliedName: 'Robin Hale' },
    ];
    const org = orgOf(rows);
    const engine = new AnonymizationEngine(undefined, 'the key of a run', true);
    const people = new PeopleOfTheRows({
      objects: objects.map(({ rules, ...object }) => ({ ...object, masked: maskedBy(rules) })),
      describe: async (name) => ({ ...DESCRIBED[name]!, keyPrefix: PREFIX[name] }),
      conn: org.conn as never,
      engine,
      automatic: {},
      about: 'run-1',
      log: vi.fn(),
      asked: vi.fn(),
      halted: () => false,
    });
    const around = await people.of('Case', rows, () => sender);
    const [hers, robins] = rows.map(
      (row) => engine.anonymize([row], sender, undefined, around!(row))[0]!,
    );
    const remi = { Id: REMI, FirstName: 'Rémi', LastName: 'Roy' };
    const [contact] = engine.anonymize([remi], PERSON('Contact'));

    expect(hers!.SuppliedName).toBe(`${contact!.FirstName} ${contact!.LastName}`);
    expect(robins!.SuppliedName).toMatch(/^fake_[0-9a-f]{8}$/);
  });

  describe('of whom a field names whole, whom no lookup points at', () => {
    const SENT = [rule('Case', 'SuppliedName', 'fake'), rule('Case', 'Subject', 'redact')];
    const OBJECTS = [
      { objectApiName: 'Case', rules: SENT },
      { objectApiName: 'Contact', where: 'Email != null', rules: PERSON('Contact') },
      { objectApiName: 'Lead', rules: PERSON('Lead') },
    ];
    const sentBy = (n: number, SuppliedName: string): Row => ({ ...caseOf(n, ''), SuppliedName });
    const byName = (soql: readonly string[]): string[] =>
      soql.filter((statement) => statement.includes('Name IN ('));
    /** The org of the people, found by their name as the org composes it. */
    const orgByName = (refuse?: RegExp): ReturnType<typeof orgOf> => {
      const org = orgOf([], refuse);
      const byId = org.conn.query.getMockImplementation()!;
      org.conn.query.mockImplementation(async (statement) => {
        const answer = await byId(statement);
        const names = [...(statement.split(' Name IN (')[1] ?? '').matchAll(/'((?:\\.|[^'])*)'/g)];
        if (names.length === 0) return answer;
        const object = /FROM (\w+)/.exec(statement)![1]!;
        const asked = names.map(([, name]) => name!.replaceAll('\\', '').toLowerCase());
        const records = org.rows[object]!.filter((row) =>
          asked.includes(`${String(row.FirstName)} ${String(row.LastName)}`.toLowerCase()),
        );
        return { totalSize: records.length, records, done: true };
      });
      return org;
    };
    beforeEach(() => {
      for (const name of ['Contact', 'Lead']) DESCRIBED[name]!.fields.push({ name: 'Name' });
    });
    afterEach(() => {
      for (const name of ['Contact', 'Lead']) DESCRIBED[name]!.fields.pop();
    });

    it('asks the people of the run for them once, within its filter, whatever the case and the order they were typed in', async () => {
      const org = orgByName();
      const run = peopleOf(org, OBJECTS, undefined, true);
      const rows = [
        sentBy(1, 'Rémi Roy'),
        sentBy(2, 'ROY,  rémi'),
        sentBy(3, "Ama O'Mensah"),
        // One word is the name of no one the org could be asked for.
        sentBy(4, 'Support'),
      ];
      expect(await run.people.of('Case', rows, () => SENT)).toBeDefined();
      await run.people.of('Case', rows, () => SENT);

      const names = `Name IN ('Rémi Roy', 'Ama O\\'Mensah')`;
      expect(byName(org.soql)).toEqual([
        `SELECT Id, FirstName, LastName FROM Contact WHERE (Email != null) AND ${names}`,
        `SELECT Id, FirstName, LastName FROM Lead WHERE ${names}`,
      ]);
      expect(await run.subjects([{ ...rows[0]!, Subject: 'Rémi Roy' }], 'Case', SENT)).toEqual([
        run.engine
          .anonymize([{ Id: REMI, FirstName: 'Rémi', LastName: 'Roy' }], PERSON('Contact'))
          .map(({ FirstName, LastName }) => `${String(FirstName)} ${String(LastName)}`)[0],
      ]);
    });

    it('counts a request for each object they are asked of, and asks nothing under rules someone wrote', async () => {
      const org = orgByName();
      const { people } = peopleOf(org, OBJECTS);
      const automatic = peopleOf(org, OBJECTS, undefined, true).people;
      const asksNone = peopleOf(org, [CASES[0]!, ...OBJECTS.slice(1)], undefined, true).people;
      expect(await automatic.readsPerBatch('Case')).toBe(
        (await asksNone.readsPerBatch('Case')) + 2,
      );
      await people.of('Case', [sentBy(1, 'Rémi Roy')], () => SENT);
      expect(byName(org.soql)).toEqual([]);
    });

    it('asks no object the org filters by no Name, as an encrypted one', async () => {
      const name = DESCRIBED.Contact!.fields.at(-1) as { filterable?: boolean };
      name.filterable = false;
      const org = orgByName();
      const { people } = peopleOf(org, OBJECTS, undefined, true);
      await people.of('Case', [sentBy(1, 'Rémi Roy')], () => SENT);
      expect(byName(org.soql)).toEqual([
        `SELECT Id, FirstName, LastName FROM Lead WHERE Name IN ('Rémi Roy')`,
      ]);
    });

    it('asks again of no object that refused, and reads its people by their ids all the same', async () => {
      const org = orgByName(/Contact WHERE .*Name IN/);
      const run = peopleOf(org, OBJECTS, undefined, true);
      await run.people.of('Case', [sentBy(1, 'Rémi Roy')], () => SENT);
      await run.people.of('Case', [sentBy(2, 'Dean Martinez')], () => SENT);
      expect(byName(org.soql).filter((soql) => soql.includes('FROM Contact'))).toHaveLength(1);
      expect(byName(org.soql).filter((soql) => soql.includes('FROM Lead'))).toHaveLength(2);

      const cases = [caseOf(3, 'Rémi a appelé', { ContactId: REMI })];
      org.rows.Case = cases;
      expect(await run.subjects(readOf(cases))).toEqual([
        `${String(run.nameOf(REMI, 'Rémi', 'Roy').FirstName)} a appelé`,
      ]);
    });

    it('asks for no one once the run is to stop', async () => {
      const org = orgByName();
      const { people } = peopleOf(org, OBJECTS, () => true, true);
      expect(await people.of('Case', [sentBy(1, 'Rémi Roy')], () => SENT)).toBeUndefined();
      expect(org.soql).toEqual([]);
    });
  });

  it('knows the people of the rows themselves by the names they hold, before any is written', async () => {
    const rules = [...PERSON('Contact'), rule('Contact', 'Description', 'redact')];
    const contacts = [
      { Id: REMI, FirstName: 'Rémi', LastName: 'Roy', Description: 'Reports to Dean Martinez' },
      { Id: DEAN, FirstName: 'Dean', LastName: 'Martinez', Description: 'Hired Rémi Roy' },
    ];
    const org = orgOf([]);
    const { subjects, nameOf } = peopleOf(org, [{ objectApiName: 'Contact', rules }]);

    const written = await subjects(contacts, 'Contact', rules);

    const remi = nameOf(REMI, 'Rémi', 'Roy');
    const dean = nameOf(DEAN, 'Dean', 'Martinez');
    expect(written).toEqual([
      `Reports to ${String(dean.FirstName)} ${String(dean.LastName)}`,
      `Hired ${String(remi.FirstName)} ${String(remi.LastName)}`,
    ]);
    expect(org.soql).toEqual([
      `SELECT Id, ReportsToId FROM Contact WHERE Id IN ('${REMI}', '${DEAN}')`,
    ]);
  });

  describe('where the template masks the last name alone of the people whose texts it redacts', () => {
    const rules = [
      { ...rule('Contact', 'LastName', 'constant'), config: { constantValue: 'Oakdale' } },
      rule('Contact', 'Description', 'redact'),
    ];
    const contacts: Row[] = [
      {
        Id: REMI,
        LastName: 'Dupont',
        Description: 'Marie Dupont a appelé pour Marie. Mme Dupont rappellera Will Müller.',
      },
      { Id: WILL, LastName: 'Müller', Description: null },
    ];
    const contactOrg = (refuse?: RegExp): ReturnType<typeof orgOf> => {
      const org = orgOf([], refuse);
      org.rows.Contact = [
        { Id: REMI, FirstName: 'Marie', LastName: 'Dupont' },
        { Id: WILL, FirstName: 'Will', LastName: 'Müller' },
      ];
      return org;
    };
    beforeEach(() => {
      DESCRIBED.Contact!.fields.push({ name: 'FirstName' });
    });
    afterEach(() => {
      DESCRIBED.Contact!.fields.pop();
    });

    it('keeps the first name the run keeps, read once for the rows', async () => {
      const org = contactOrg();
      const { subjects, people, asked } = peopleOf(org, [{ objectApiName: 'Contact', rules }]);

      expect(await people.readsPerBatch('Contact')).toBe(1 + 1 + 1);
      const [written] = await subjects(contacts, 'Contact', rules);
      await subjects(contacts, 'Contact', rules);

      expect(written).toBe(
        'Marie Oakdale a appelé pour Marie. Mme Oakdale rappellera Will Oakdale.',
      );
      expect(org.soql.filter((soql) => soql.includes('FirstName'))).toEqual([
        `SELECT Id, FirstName FROM Contact WHERE Id IN ('${REMI}', '${WILL}')`,
      ]);
      // The first names once, the lookups of each page.
      expect(asked).toHaveBeenCalledTimes(3);
    });

    it('takes the last names all the same where the org refuses the first ones, and names the object', async () => {
      const { subjects, people } = peopleOf(contactOrg(/SELECT Id, FirstName FROM/), [
        { objectApiName: 'Contact', rules },
      ]);
      const [written] = await subjects(contacts, 'Contact', rules);
      expect(written).toMatch(/Oakdale a appelé pour Marie\. Mme Oakdale rappellera/);
      expect(people.notRead).toEqual(['Contact']);
    });

    it('masks nothing once the run is to stop before that read', async () => {
      const org = contactOrg();
      const { people } = peopleOf(org, [{ objectApiName: 'Contact', rules }], () => true);
      expect(await people.of('Contact', contacts, () => rules)).toBeUndefined();
      expect(org.soql).toEqual([]);
    });
  });

  it('masks the texts all the same where the org refuses who they are about, names the object, and stops asking', async () => {
    const cases = [caseOf(1, 'Rémi a appelé au 01 23 45 67 89', { ContactId: REMI })];
    const org = orgOf(cases, /FROM Contact/);
    const { subjects, people, log } = peopleOf(org, CASES);

    expect(people.notRead).toEqual([]);
    const [written] = await subjects(readOf(cases));
    await subjects(readOf([{ ...cases[0]!, Id: '500000000000009AAA' }]));

    expect(written).toMatch(/^Rémi a appelé au \+3363998\d{4}$/);
    expect(people.notRead).toEqual(['Contact']);
    expect(org.soql.filter((soql) => soql.includes('FROM Contact'))).toHaveLength(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/^\[WARN\] run-1: Contact was not read/);
    expect(log.mock.calls[0]![0]).not.toContain('Rémi');
  });

  describe('where the connection drops', () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    const dropped = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    /** What a promise comes to, the waits between two tries passed over. */
    const waited = async <T>(outcome: Promise<T>): Promise<T> => {
      void outcome.catch(() => undefined);
      await vi.runAllTimersAsync();
      return outcome;
    };

    it.each([
      ['the lookups', /FROM Case/],
      ['the people', /FROM Contact/],
    ])('asks again for %s, and sets no object aside', async (_what, statement) => {
      vi.useFakeTimers();
      const cases = [
        caseOf(1, 'Rémi a appelé', { ContactId: REMI }),
        caseOf(2, 'Dean called', { ContactId: DEAN }),
      ];
      let drops = 2;
      const org = orgOf(cases, statement, dropped);
      const answer = org.conn.query.getMockImplementation()!;
      org.conn.query.mockImplementation(async (soql) => {
        if (statement.test(soql) && drops-- <= 0) return orgOf(cases).conn.query(soql);
        return answer(soql);
      });
      const { subjects, nameOf, people, log } = peopleOf(org, CASES);

      expect(await waited(subjects(readOf([cases[0]!])))).toEqual([
        `${String(nameOf(REMI, 'Rémi', 'Roy').FirstName)} a appelé`,
      ]);
      expect(await waited(subjects(readOf([cases[1]!])))).toEqual([
        `${String(nameOf(DEAN, 'Dean', 'Martinez').FirstName)} called`,
      ]);
      expect(people.notRead).toEqual([]);
      expect(log).not.toHaveBeenCalled();
    });

    it('fails as the read of a page does when it stays down, and knows them once it is back', async () => {
      vi.useFakeTimers();
      const cases = [caseOf(1, 'Rémi a appelé', { ContactId: REMI })];
      let down = true;
      const org = orgOf(cases, undefined);
      const answer = org.conn.query.getMockImplementation()!;
      org.conn.query.mockImplementation(async (soql) => {
        if (down && soql.includes('FROM Contact')) throw dropped();
        return answer(soql);
      });
      const { subjects, nameOf, people, asked } = peopleOf(org, CASES);

      await expect(waited(subjects(readOf(cases)))).rejects.toThrow('socket hang up');
      // One of the cases, four of the contacts: each is a request of the org's day.
      expect(asked).toHaveBeenCalledTimes(5);
      expect(people.notRead).toEqual([]);

      down = false;
      expect(await waited(subjects(readOf(cases)))).toEqual([
        `${String(nameOf(REMI, 'Rémi', 'Roy').FirstName)} a appelé`,
      ]);
    });
  });

  it('says how to find and take out the names it could not read, by whether the run kept the values', async () => {
    const cases = [caseOf(1, 'Rémi a appelé', { ContactId: REMI })];
    const { subjects, people } = peopleOf(orgOf(cases, /FROM Contact/), CASES);
    expect(people.notReadSentence('run-1-snapshot')).toBe('');
    await subjects(readOf(cases));
    expect(people.notReadSentence('run-1-snapshot')).toBe(
      ' The org refused to give, in Contact, whom the texts of this masking are about: their ' +
        'names may stay in those texts. Verify the masking to find them. To take them out, ' +
        'restore run-1-snapshot, let the user this run connects as read Contact, and mask again.',
    );
    expect(people.notReadSentence(undefined)).toMatch(
      /No snapshot kept those names to look for: read those texts, or mask their fields with a method that replaces them whole, Nullify or Constant\.$/,
    );
  });

  it('gives nothing once the run is to stop, before a read or after the last, and still answers rows without a text', async () => {
    const cases = [caseOf(1, 'Rémi a appelé', { ContactId: REMI })];
    for (const statements of [0, 1, 2]) {
      const org = orgOf(cases);
      const { people } = peopleOf(org, CASES, () => org.soql.length >= statements);
      expect(await people.of('Case', readOf(cases), () => TEXT)).toBeUndefined();
      expect(org.soql).toHaveLength(statements);
      expect(await people.of('Case', [{ Id: cases[0]!.Id }], () => TEXT)).toBeDefined();
    }
  });
});

describe('textsFirst', () => {
  const of = (name: string, ...rules: Array<[string, string]>) => ({
    name,
    rules: rules.map(([field, ruleType]) => ({ fieldPattern: `${name}.${field}`, ruleType })),
  });
  const contact = of('Contact', ['FirstName', 'fake'], ['LastName', 'fake'], ['Email', 'hash']);
  const lead = of('Lead', ['FirstName', 'mask'], ['LastName', 'mask'], ['Description', 'redact']);
  const texts = of('Case', ['Subject', 'redact'], ['SuppliedPhone', 'mask']);
  const account = of('Account', ['Phone', 'mask']);
  const order = (...objects: ReadonlyArray<typeof contact>): string[] =>
    textsFirst(objects, ({ rules }) => rules).map(({ name }) => name);

  it('puts the people last where another object has a text to redact, each in the order it came', () => {
    expect(order(contact, lead, account, texts)).toEqual(['Account', 'Case', 'Contact', 'Lead']);
  });

  it('puts among them an object named by its Name, which its own fields say is a person', () => {
    const patient = of('Patient__c', ['Name', 'fake'], ['DOB__c', 'nullify']);
    const invoice = of('Invoice__c', ['Name', 'fake'], ['DOB__c', 'nullify']);
    expect(order(patient, invoice, texts)).toEqual(['Invoice__c', 'Case', 'Patient__c']);
  });

  it('keeps the order where no other object has one', () => {
    expect(order(contact, lead, account)).toEqual(['Contact', 'Lead', 'Account']);
    expect(order()).toEqual([]);
  });
});

describe('the name of a person, taken ahead of their record', () => {
  it('is drawn without their texts, which say nothing of it and are read once their turn comes', async () => {
    const contact = [...PERSON('Contact'), rule('Contact', 'Description', 'redact')];
    const cases = [caseOf(1, 'Dean Martinez called', { ContactId: DEAN })];
    const { subjects, engine, nameOf } = peopleOf(orgOf(cases), [
      { objectApiName: 'Case', rules: TEXT },
      { objectApiName: 'Contact', rules: contact },
    ]);
    const ahead = vi.spyOn(engine, 'anonymizeAhead');

    const [subject] = await subjects(readOf(cases));

    const { FirstName, LastName } = nameOf(DEAN, 'Dean', 'Martinez');
    expect(subject).toBe(`${String(FirstName)} ${String(LastName)} called`);
    expect(ahead).toHaveBeenCalled();
    const asked = ahead.mock.calls.flatMap(([, rules]) => rules.map((of) => of.fieldApiName));
    expect(asked).not.toContain('Description');
  });

  it('is the one their record is written with where their first name is read as a text', async () => {
    const contact = [rule('Contact', 'FirstName', 'redact'), rule('Contact', 'LastName', 'fake')];
    const cases = [caseOf(1, 'Dean Martinez called', { ContactId: DEAN })];
    const { subjects, engine } = peopleOf(orgOf(cases), [
      { objectApiName: 'Case', rules: TEXT },
      { objectApiName: 'Contact', rules: contact },
    ]);
    const [subject] = await subjects(readOf(cases));
    const [record] = engine.anonymize(
      [{ Id: DEAN, FirstName: 'Dean', LastName: 'Martinez' }],
      contact,
    );
    expect(record!['LastName']).not.toBe('Martinez');
    expect(subject).toBe(`${String(record!['FirstName'])} ${String(record!['LastName'])} called`);
  });
});
