import { deflateRawSync, inflateRawSync } from 'node:zlib';

import { describe, it, expect, beforeEach } from 'vitest';

import type { AutopilotAnonymizationRule, ApiName } from '@sandforge/shared';

/** Local alias matching the autopilot domain name. */
type AnonymizationRule = AutopilotAnonymizationRule;

import { isMadeUpName, PersonaRegistry, SmartAnonymizer } from './SmartAnonymizer.js';

/** Helper to create an anonymization rule fixture. */
function makeRule(overrides: Partial<AnonymizationRule> = {}): AnonymizationRule {
  return {
    objectApiName: 'Contact' as ApiName,
    fieldApiName: 'Email',
    method: 'fake',
    piiCategory: 'PII',
    aiConfidence: 0.95,
    userOverridden: false,
    ...overrides,
  };
}

describe('PersonaRegistry', () => {
  let registry: PersonaRegistry;

  beforeEach(() => {
    registry = new PersonaRegistry();
  });

  it('gives a record again the name its copy holds, and gives it to no one else', () => {
    registry.giveAgain('003xx000001', 'Logan', 'ASHFORD');
    expect(registry.getPersona('003xx000001')).toMatchObject({
      firstName: 'Logan',
      lastName: 'Ashford',
    });
    const others = Array.from({ length: 2_000 }, (_, at) => registry.getPersona(`003yy${at}`));
    expect(others.filter((one) => one.firstName === 'Logan' && one.lastName === 'Ashford')).toEqual(
      [],
    );
  });

  it('gives no name again that none of its lists holds, nor to a record it named already', () => {
    const { firstName, lastName } = registry.getPersona('003xx000001');
    registry.giveAgain('003xx000001', 'Logan', 'Ashford');
    expect(registry.getPersona('003xx000001')).toMatchObject({ firstName, lastName });
    registry.giveAgain('003xx000002', 'Ines', 'Brulgant');
    expect(registry.getPersona('003xx000002').lastName).not.toBe('Brulgant');
  });

  it('tells a name a run makes up from someone’s', () => {
    const made = registry.getPersona('003xx000001');
    for (const name of [
      made.firstName,
      made.lastName,
      made.company,
      `${made.firstName} ${made.lastName}`,
      made.lastName.toUpperCase(),
      'fake_0a1b2c3d',
    ]) {
      expect(isMadeUpName(name), name).toBe(true);
    }
    for (const name of ['Brulgant', 'Ines Brulgant', `${made.firstName} Brulgant`, '', null, 12]) {
      expect(isMadeUpName(name), String(name)).toBe(false);
    }
  });

  it('returns the same persona for the same ID', () => {
    const persona1 = registry.getPersona('003xx000001');
    const persona2 = registry.getPersona('003xx000001');
    expect(persona1).toStrictEqual(persona2);
  });

  it('returns different personas for different IDs', () => {
    // Under a key of its own: the default key is random, and one key in about
    // four hundred gives these two ids the same name, which failed the test on
    // that run. A fixed key keeps the check on the id, run after run.
    const keyed = new PersonaRegistry('persona-test-key');
    const persona1 = keyed.getPersona('003xx000001');
    const persona2 = keyed.getPersona('003xx000002');
    expect(persona1.sourceRecordId).not.toBe(persona2.sourceRecordId);
    expect(
      persona1.firstName === persona2.firstName &&
        persona1.lastName === persona2.lastName &&
        persona1.email === persona2.email,
    ).toBe(false);
  });

  it('generates a valid email format', () => {
    const persona = registry.getPersona('003xx000001');
    expect(persona.email).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.com$/);
    expect(persona.email.startsWith(`${persona.firstName.toLowerCase()}.`)).toBe(true);
  });

  it('gives 1 220 records 1 220 names and 1 220 addresses of their own', () => {
    // A run over 1 220 contacts drew from twenty given names and twenty
    // surnames: four hundred people at most, and as many addresses.
    const ids = Array.from({ length: 1220 }, (_, i) => `003xx${String(i).padStart(7, '0')}`);
    const personas = ids.map((id) => registry.getPersona(id));
    expect(new Set(personas.map((p) => `${p.firstName} ${p.lastName}`)).size).toBe(1220);
    expect(new Set(personas.map((p) => p.email)).size).toBe(1220);
  });

  it('keeps a record on the persona it first drew, after others drew theirs', () => {
    const first = registry.getPersona('003xx000001');
    for (let i = 2; i < 500; i++) registry.getPersona(`003xx${String(i).padStart(6, '0')}`);
    expect(registry.getPersona('003xx000001')).toStrictEqual(first);
  });

  it('gives the same people to the same records read in the same order, in a fresh registry', () => {
    const ids = Array.from({ length: 300 }, (_, i) => `003xx${String(i).padStart(7, '0')}`);
    const once = ids.map((id) => new PersonaRegistry('key-a').getPersona(id));
    const keyed = new PersonaRegistry('key-a');
    const run = ids.map((id) => keyed.getPersona(id));
    const again = new PersonaRegistry('key-a');
    expect(ids.map((id) => again.getPersona(id))).toStrictEqual(run);
    // The first record draws no name twice: alone, or first of a run, it is the same person.
    expect(run[0]).toStrictEqual(once[0]);
  });

  it('tracks size correctly', () => {
    expect(registry.size).toBe(0);
    registry.getPersona('003xx000001');
    expect(registry.size).toBe(1);
    registry.getPersona('003xx000002');
    expect(registry.size).toBe(2);
    // Same ID does not increase count
    registry.getPersona('003xx000001');
    expect(registry.size).toBe(2);
  });

  it('clears all personas', () => {
    registry.getPersona('003xx000001');
    registry.getPersona('003xx000002');
    expect(registry.size).toBe(2);
    registry.clear();
    expect(registry.size).toBe(0);
  });

  it('gives an id the same persona under the same key, in a fresh registry', () => {
    const first = new PersonaRegistry('key-a').getPersona('003xx000001');
    const second = new PersonaRegistry('key-a').getPersona('003xx000001');
    expect(second).toStrictEqual(first);
  });

  describe('carrying on from another registry', () => {
    /** `count` record ids, from `from` on. */
    const idsOf = (count: number, from = 0): string[] =>
      Array.from({ length: count }, (_, i) => `003xx${String(from + i).padStart(7, '0')}`);

    it('gives none of the names and none of the addresses the registry it carries on from gave', () => {
      // A resume of a masking run: the run gave 2 000 names, and a registry
      // starting with none given handed out again about a fifth of them.
      for (const resumeKey of ['key-a', 'key-b']) {
        const run = new PersonaRegistry('key-a');
        const first = idsOf(2000).map((id) => run.getPersona(id));
        const resume = new PersonaRegistry(resumeKey);
        expect(resume.continueFrom(run.namesGiven())).toBe(true);
        const second = idsOf(500, 2000).map((id) => resume.getPersona(id));

        const all = [...first, ...second];
        expect(new Set(all.map((p) => `${p.firstName} ${p.lastName}`)).size).toBe(2500);
        expect(new Set(all.map((p) => p.email)).size).toBe(2500);
      }
    });

    it('says in the address of a name given again how many times it was given, past the ten thousand names', () => {
      const run = new PersonaRegistry('key-a');
      const first = idsOf(12_000).map((id) => run.getPersona(id));
      expect(new Set(first.map((p) => p.email)).size).toBe(12_000);

      // Nearly every name is taken: the resume gives most of its rows one again.
      const full = new PersonaRegistry('key-a');
      full.continueFrom(run.namesGiven());
      const again = idsOf(300, 12_000).map((id) => full.getPersona(id));
      const taken = new Set(first.map((p) => `${p.firstName} ${p.lastName}`));
      const givenAgain = again.filter((p) => taken.has(`${p.firstName} ${p.lastName}`));
      expect(givenAgain.length).toBeGreaterThan(250);
      for (const persona of givenAgain) {
        expect(persona.email).toMatch(
          new RegExp(
            `^${persona.firstName.toLowerCase()}\\.${persona.lastName.toLowerCase()}\\d+\\.[0-9a-f]{4}@example\\.com$`,
          ),
        );
      }
      const emails = new Set([...first, ...again].map((p) => p.email));
      expect(emails.size).toBe(12_300);
    });

    it('keeps the first address of a name as it was: its name and its token', () => {
      const persona = new PersonaRegistry('key-a').getPersona('003xx000001');
      expect(persona.email).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.com$/);
    });

    it('refuses what no registry wrote, and changes nothing', () => {
      const registry = new PersonaRegistry('key-a');
      const alone = new PersonaRegistry('key-a').getPersona('003xx000001');

      expect(registry.continueFrom('not what a registry writes')).toBe(false);
      expect(registry.continueFrom(Buffer.from('short').toString('base64'))).toBe(false);
      expect(registry.getPersona('003xx000001')).toStrictEqual(alone);
    });

    it('keeps the counts small: a few kilobytes for thousands of names', () => {
      const run = new PersonaRegistry('key-a');
      idsOf(5000).forEach((id) => run.getPersona(id));
      expect(run.namesGiven().length).toBeLessThan(20_000);
    });
  });

  describe('people drawn ahead of their own record, for a text that names them', () => {
    const idsOf = (count: number, from = 0): string[] =>
      Array.from({ length: count }, (_, i) => `003xx${String(from + i).padStart(7, '0')}`);
    const nameOf = (person: { firstName: string; lastName: string }): string =>
      `${person.firstName} ${person.lastName}`;

    it('gives a record the name drawn ahead for it, once the people were forgotten and in a registry that carries on, whatever its key', () => {
      const run = new PersonaRegistry('key-a');
      const ahead = idsOf(500).map((id) => run.getPersona(id, {}, true));
      run.forgetRecords();
      // Others drawn before their turn comes: none takes a name given ahead.
      const others = idsOf(500, 500).map((id) => run.getPersona(id));
      const own = idsOf(250).map((id) => run.getPersona(id));
      const resume = new PersonaRegistry('key-b');
      expect(resume.continueFrom(run.namesGiven())).toBe(true);
      const resumed = idsOf(500).map((id) => resume.getPersona(id));

      expect(own.map(nameOf)).toEqual(ahead.slice(0, 250).map(nameOf));
      expect(resumed.map(nameOf)).toEqual(ahead.map(nameOf));
      expect(new Set([...ahead, ...others].map(nameOf)).size).toBe(1000);
      // Drawn twice, given once: the address of a name does not say it was given again.
      const addresses = [...others, ...resumed].map((p) => p.email);
      expect(new Set(addresses).size).toBe(1000);
      for (const address of addresses) expect(address).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@/);
    });

    it('still does once more were drawn ahead than there are names, and through a resume', () => {
      const held = { firstName: 'Riley', lastName: 'Oakford' };
      const run = new PersonaRegistry('key-a');
      const ids = idsOf(11_000);
      const ahead = ids.map((id) => nameOf(run.getPersona(id, held, true)));
      run.forgetRecords();
      const own = ids.map((id) => run.getPersona(id, held));
      const resume = new PersonaRegistry('key-b');
      expect(resume.continueFrom(run.namesGiven())).toBe(true);

      expect(own.map(nameOf)).toEqual(ahead);
      expect(ids.map((id) => nameOf(resume.getPersona(id, held)))).toEqual(ahead);
      expect(ahead.some((name) => /^Riley |Oakford$/.test(name))).toBe(false);
      expect(new Set(own.map((p) => p.email)).size).toBe(11_000);
      // What a checkpoint takes, whatever the org holds.
      expect(run.namesGiven().length).toBeLessThan(160_000);
    });

    it('gives a company the name drawn ahead for it, whose draws were done again, and through a resume', () => {
      const run = new PersonaRegistry('key-a');
      // Enough of them for one in seven to draw again, the names given by then.
      const ids = idsOf(3000);
      const ahead = ids.map((id) => run.getPersona(id, {}, true).company);
      run.forgetRecords();
      const own = ids.map((id) => run.getPersona(id).company);
      const resume = new PersonaRegistry('key-b');
      expect(resume.continueFrom(run.namesGiven())).toBe(true);

      expect(own.filter((company, at) => company !== ahead[at])).toEqual([]);
      expect(ids.map((id) => resume.getPersona(id).company)).toEqual(ahead);
    });

    it('is told by nothing the registry writes: no id of a record, nor the key', () => {
      const run = new PersonaRegistry('key-a');
      run.getPersona('003xx0000001', {}, true);
      const written = inflateRawSync(Buffer.from(run.namesGiven(), 'base64')).toString('latin1');
      expect(written).not.toContain('003xx0000001');
      expect(written).not.toContain('key-a');
      // Cut short, it is what no registry writes.
      const cut = deflateRawSync(Buffer.from(written.slice(0, -3), 'latin1')).toString('base64');
      expect(new PersonaRegistry('key-a').continueFrom(cut)).toBe(false);
    });
  });

  it('draws personas from the key, not from the id alone', () => {
    // A persona picked from the bare id is the same in every installation, so
    // anyone holding a list of candidate ids can tell which one a fake stands for.
    const ids = ['003xx000001', '003xx000002', '003xx000003'];
    const underA = ids.map((id) => new PersonaRegistry('key-a').getPersona(id));
    const underB = ids.map((id) => new PersonaRegistry('key-b').getPersona(id));
    expect(underB).not.toStrictEqual(underA);
  });
});

describe('SmartAnonymizer', () => {
  let anonymizer: SmartAnonymizer;
  let registry: PersonaRegistry;

  beforeEach(() => {
    registry = new PersonaRegistry();
    anonymizer = new SmartAnonymizer(registry);
  });

  describe('fake method', () => {
    it('uses persona for known fields (FirstName, Email, Phone)', () => {
      const records = [
        {
          Id: '003xx000001',
          FirstName: 'John',
          LastName: 'Doe',
          Email: 'john@real.com',
          Phone: '555-1234',
        },
      ];
      const rules = [
        makeRule({ fieldApiName: 'FirstName', method: 'fake' }),
        makeRule({ fieldApiName: 'LastName', method: 'fake' }),
        makeRule({ fieldApiName: 'Email', method: 'fake' }),
        makeRule({ fieldApiName: 'Phone', method: 'fake' }),
      ];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      const persona = registry.getPersona('003xx000001');

      expect(records[0].FirstName).toBe(persona.firstName);
      expect(records[0].LastName).toBe(persona.lastName);
      expect(records[0].Email).toBe(persona.email);
      expect(records[0].Phone).toBe(persona.phone);
    });

    it('uses persona for address fields', () => {
      const records = [
        {
          Id: '003xx000001',
          MailingStreet: '123 Real St',
          MailingCity: 'Realtown',
          MailingPostalCode: '12345',
        },
      ];
      const rules = [
        makeRule({ fieldApiName: 'MailingStreet', method: 'fake' }),
        makeRule({ fieldApiName: 'MailingCity', method: 'fake' }),
        makeRule({ fieldApiName: 'MailingPostalCode', method: 'fake' }),
      ];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      const persona = registry.getPersona('003xx000001');

      expect(records[0].MailingStreet).toBe(persona.address);
      expect(records[0].MailingCity).toBe(persona.city);
      expect(records[0].MailingPostalCode).toBe(persona.postalCode);
    });

    it("gives a lead's street the persona's, as a contact's mailing street", () => {
      const records = [{ Id: '00Qxx000001', Street: '123 Real St' }];

      anonymizer.anonymize(
        records,
        [{ ...makeRule({ fieldApiName: 'Street', method: 'fake' }), objectApiName: 'Lead' }],
        'Lead' as ApiName,
      );

      expect(records[0].Street).toBe(registry.getPersona('00Qxx000001').address);
    });

    it('returns deterministic fallback for unmapped fields', () => {
      const records = [{ Id: '003xx000001', CustomField__c: 'secret data' }];
      const rules = [makeRule({ fieldApiName: 'CustomField__c', method: 'fake' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0].CustomField__c).toMatch(/^fake_[0-9a-f]+$/);
    });

    it('gives the same persona for the same salt', () => {
      const rules = [
        makeRule({ fieldApiName: 'FirstName', method: 'fake' }),
        makeRule({ fieldApiName: 'LastName', method: 'fake' }),
        makeRule({ fieldApiName: 'Phone', method: 'fake' }),
      ];
      const first = [{ Id: '003xx000001', FirstName: 'John', LastName: 'Doe', Phone: '1' }];
      const second = [{ Id: '003xx000001', FirstName: 'John', LastName: 'Doe', Phone: '1' }];

      new SmartAnonymizer(undefined, 'salt-a').anonymize(first, rules, 'Contact' as ApiName);
      new SmartAnonymizer(undefined, 'salt-a').anonymize(second, rules, 'Contact' as ApiName);

      expect(second).toStrictEqual(first);
    });

    it('gives a record that is someone, named in Name alone, a first and a last name, and an account a company', () => {
      const named = (objectApiName: string, id: string) =>
        anonymizer.anonymize(
          [{ Id: id, Name: 'Jeanne Martinez' }],
          [
            makeRule({
              objectApiName: objectApiName as ApiName,
              fieldApiName: 'Name',
              fieldType: 'string',
              fieldLength: 255,
            }),
          ],
          objectApiName as ApiName,
        )[0]?.Name;

      for (const [objectApiName, id] of [
        ['ServiceResource', '0Hnxx000001'],
        ['MessagingEndUser', '0PAxx000001'],
      ] as const) {
        const written = named(objectApiName, id);
        const persona = registry.getPersona(id);
        expect(written, objectApiName).toBe(`${persona.firstName} ${persona.lastName}`);
      }
      expect(named('Account', '001xx000001')).toBe(registry.getPersona('001xx000001').company);
    });

    describe('a source anonymized before, whose names are the ones a persona draws from', () => {
      const FIELDS = ['FirstName', 'LastName', 'Company', 'MailingCity'];
      const rules = FIELDS.map((fieldApiName) => makeRule({ fieldApiName, method: 'fake' }));
      /** Leads anonymized once, under a key of their own. */
      const anonymizedOnce = (count: number, key = 'first-run') =>
        new SmartAnonymizer(undefined, key).anonymize(
          Array.from({ length: count }, (_, i) => ({
            Id: `00Qxx${String(i).padStart(10, '0')}`,
            FirstName: 'Ada',
            LastName: 'Lovelace',
            Company: 'Analytical Engines',
            MailingCity: 'Realtown',
          })),
          rules,
          'Contact' as ApiName,
        );
      const copyOf = (rows: Record<string, unknown>[]) => rows.map((row) => ({ ...row }));

      it('gives no record the first name, last name, company or city it already held', () => {
        const once = anonymizedOnce(1000);
        const twice = new SmartAnonymizer(undefined, 'second-run').anonymize(
          copyOf(once),
          rules,
          'Contact' as ApiName,
        );

        for (const field of FIELDS) {
          expect(
            twice.filter((row, at) => row[field] === once[at]?.[field]),
            field,
          ).toHaveLength(0);
        }
        // As many people as records all the same.
        expect(new Set(twice.map((row) => `${row.FirstName} ${row.LastName}`)).size).toBe(1000);
      });

      it('takes the name for the same one whatever its capitals, its accents and its spaces', () => {
        const { firstName } = new PersonaRegistry('some-key').getPersona('003xx000001');
        const [row] = new SmartAnonymizer(undefined, 'some-key').anonymize(
          [{ Id: '003xx000001', FirstName: ` ${firstName.toUpperCase()} ` }],
          rules,
          'Contact' as ApiName,
        );
        expect(row?.FirstName).not.toBe(firstName);
      });

      it('gives a record named in Name alone another whole name than its own', () => {
        const { firstName, lastName } = new PersonaRegistry('some-key').getPersona('0Hnxx000001');
        const [row] = new SmartAnonymizer(undefined, 'some-key').anonymize(
          [{ Id: '0Hnxx000001', Name: `${firstName} ${lastName}` }],
          [makeRule({ objectApiName: 'ServiceResource' as ApiName, fieldApiName: 'Name' })],
          'ServiceResource' as ApiName,
        );
        expect(row?.Name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
        expect(row?.Name).not.toBe(`${firstName} ${lastName}`);
      });

      it('gives none the name it held in a field of an admin, a first, a middle, a last or a whole one', () => {
        const OWN = ['Prenom__c', 'Second_Prenom__c', 'Nom_de_famille__c', 'Nom_Prenom__c'];
        const ownRules = OWN.map((fieldApiName) =>
          makeRule({
            objectApiName: 'Participant__c' as ApiName,
            fieldApiName,
            fieldType: 'string',
            fieldLength: 80,
            method: 'fake',
          }),
        );
        const run = (key: string, rows: Record<string, unknown>[]) =>
          new SmartAnonymizer(undefined, key).anonymize(
            rows,
            ownRules,
            'Participant__c' as ApiName,
          );
        const once = run(
          'first-run',
          Array.from({ length: 12_000 }, (_, i) => ({
            Id: `a00xx${String(i).padStart(10, '0')}`,
            Prenom__c: 'Ada',
            Second_Prenom__c: 'Augusta',
            Nom_de_famille__c: 'Lovelace',
            Nom_Prenom__c: 'Lovelace Ada',
          })),
        );
        const twice = run('second-run', copyOf(once));

        for (const field of OWN) {
          expect(
            twice.filter((row, at) => row[field] === once[at]?.[field]),
            field,
          ).toHaveLength(0);
          expect(String(twice[0]?.[field]), field).toMatch(/^[A-Z][a-z]+( [A-Z][a-z]+)?$/);
        }
      });

      it('gives the same person again under the same key to the same record', () => {
        const once = anonymizedOnce(50);
        const [one, other] = [1, 2].map(() =>
          new SmartAnonymizer(undefined, 'second-run').anonymize(
            copyOf(once),
            rules,
            'Contact' as ApiName,
          ),
        );
        expect(other).toStrictEqual(one);
      });

      it('gives none its own name back once every name was given', () => {
        const all = new PersonaRegistry('all-given');
        for (let i = 0; i < 12_000; i++) all.getPersona(`given-${i}`);
        const once = anonymizedOnce(500);
        const last = new PersonaRegistry('last-run');
        expect(last.continueFrom(all.namesGiven())).toBe(true);
        const twice = new SmartAnonymizer(last).anonymize(
          copyOf(once),
          rules,
          'Contact' as ApiName,
        );
        for (const field of FIELDS) {
          expect(
            twice.filter((row, at) => row[field] === once[at]?.[field]),
            field,
          ).toHaveLength(0);
        }
      });
    });

    it('writes an address under a domain nobody receives mail at into an email field it has no persona value for', () => {
      // A token alone is refused by an email field: INVALID_EMAIL_ADDRESS.
      const records = [{ Id: '003xx000001', Backup_Email__c: 'jeanne.martin@source.test' }];
      const rules = [
        makeRule({ fieldApiName: 'Backup_Email__c', method: 'fake', fieldType: 'email' }),
      ];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);

      expect(records[0].Backup_Email__c).toMatch(/^fake_[0-9a-f]{8}@example\.invalid$/);
    });

    describe('a field that holds addresses', () => {
      const recipients = (over: Partial<AnonymizationRule> = {}): AnonymizationRule =>
        makeRule({
          objectApiName: 'EmailMessage' as ApiName,
          fieldApiName: 'ToAddress',
          fieldType: 'textarea',
          fieldLength: 4000,
          ...over,
        });
      const over = (
        rules: AnonymizationRule[],
        record: Record<string, unknown>,
        by = anonymizer,
      ): Record<string, unknown> =>
        by.anonymize([{ Id: '02sxx000001', ...record }], rules, rules[0].objectApiName)[0];

      it('writes one address for each recipient of an email, the one their record was given', () => {
        const [jane] = anonymizer.anonymize(
          [{ Id: '003xx000001', Email: 'jane@acme.com' }],
          [makeRule({ fieldType: 'email' })],
          'Contact' as ApiName,
        );

        const written = over([recipients(), recipients({ fieldApiName: 'CcAddress' })], {
          ToAddress: 'Jane Doe <Jane@acme.com>; bob@acme.com',
          CcAddress: 'bob@acme.com',
        });

        const [first, second, ...rest] = String(written['ToAddress']).split('; ');
        expect(first).toBe(jane['Email']);
        expect(second).toMatch(/^fake_[0-9a-f]{8}@example\.invalid$/);
        expect(rest).toEqual([]);
        expect(written['CcAddress']).toBe(second);
      });

      it('gives a contact met after an email the address that email gave them', () => {
        const email = over([recipients()], { ToAddress: 'jane@acme.com' });
        const contacts = anonymizer.anonymize(
          ['003xx000001', '003xx000002'].map((Id) => ({ Id, Email: 'jane@acme.com' })),
          [makeRule({ fieldType: 'email' })],
          'Contact' as ApiName,
        );

        expect(contacts[0]['Email']).toBe(email['ToAddress']);
        // Another record that shares it keeps an address of its own.
        expect(contacts[1]['Email']).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.com$/);
      });

      it.each(['hash', 'mask', 'redact', 'shuffle', 'preserve_format', 'generalize'] as const)(
        'writes an address for each whatever the method: %s',
        (method) => {
          const rules = [
            recipients({ method }),
            recipients({
              fieldApiName: 'FromAddress',
              fieldType: 'email',
              fieldLength: 80,
              method,
            }),
          ];
          const written = over(rules, {
            ToAddress: 'jane@acme.com; bob@acme.com',
            FromAddress: 'jane@acme.com',
          });

          expect(String(written['ToAddress']).split('; ')).toHaveLength(2);
          for (const address of `${written['ToAddress']}; ${written['FromAddress']}`.split('; ')) {
            expect(address, method).toMatch(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
          }
        },
      );

      it('makes up a recipient that is no address, and empties the field where the method does', () => {
        expect(
          over([recipients()], { ToAddress: 'undisclosed-recipients:;' })['ToAddress'],
        ).toMatch(/^fake_[0-9a-f]{8}@example\.invalid$/);
        for (const [method, empty] of [
          ['nullify', null],
          ['constant', ''],
        ] as const) {
          const written = over([recipients({ method })], { ToAddress: 'jane@acme.com' });
          expect(written['ToAddress']).toBe(empty);
        }
      });

      it('holds 100 recipients to their field, once the run made each unreachable', () => {
        const ToAddress = Array.from({ length: 100 }, (_, i) => `someone${i}@acme.com`).join('; ');
        anonymizer.anonymize(
          ToAddress.split('; ').map((Email, i) => ({ Id: `003xx${i}`, Email })),
          [makeRule({ fieldType: 'email' })],
          'Contact' as ApiName,
        );

        const written = String(over([recipients()], { ToAddress })['ToAddress']).split('; ');

        expect(new Set(written).size).toBe(100);
        const sent = written.map((one) => (one.endsWith('.invalid') ? one : `${one}.invalid`));
        expect(sent.join('; ').length).toBeLessThanOrEqual(4000);
      });

      it('reads a custom text named for an email so, and leaves one that holds no address its token', () => {
        const text = (fieldApiName: string, over_: Partial<AnonymizationRule> = {}) =>
          recipients({ fieldApiName, fieldType: 'string', fieldLength: 255, ...over_ });
        const rules = [
          text('Emails__c'),
          text('Email_Language__c'),
          text('Unique_Email__c', { unique: true }),
        ];
        const written = over(rules, {
          Emails__c: 'jane@acme.com, bob@acme.com',
          Email_Language__c: 'French',
          Unique_Email__c: 'jane@acme.com',
        });

        expect(String(written['Emails__c'])).toMatch(
          /^fake_[0-9a-f]{8}@example\.invalid; fake_[0-9a-f]{8}@example\.invalid$/,
        );
        expect(written['Email_Language__c']).toMatch(/^fake_[0-9a-f]{8}$/);
        expect(written['Unique_Email__c']).toMatch(/^fake_[0-9a-f]{8}$/);
      });

      it('writes one number for each a text named for a phone holds, and a token for one alone', () => {
        const rules = ['Phones__c', 'SMS_Number__c', 'Night_Phones__c'].map((fieldApiName) =>
          recipients({ fieldApiName, fieldType: 'string', fieldLength: 255 }),
        );
        const written = over(rules, {
          Phones__c: '06 12 34 56 78 / 07 11 22 33 44',
          SMS_Number__c: '06 12 34 56 78',
          Night_Phones__c: '٠٥٠ ١٢٣ ٤٥٦٧ / ٠٥٥ ٧٦٥ ٤٣٢١',
        });

        expect(written['Phones__c']).toMatch(/^\+3363998\d{4}; \+3363998\d{4}$/);
        expect(written['SMS_Number__c']).toMatch(/^fake_[0-9a-f]{8}$/);
        // Typed in the digits of another script: two numbers, never one for both.
        const [one, other] = String(written['Night_Phones__c']).split('; ');
        for (const drawn of [one, other]) expect(drawn).toMatch(/^\+3363998\d{4}$/);
        expect(other).not.toBe(one);
      });
    });

    it('writes a number of the range kept for fiction into a phone field it has no persona value for', () => {
      const records = [
        { Id: '003xx000001', Astreinte__c: '06 12 34 56 78' },
        { Id: '003xx000002', Astreinte__c: '06 98 76 54 32' },
      ];
      const rules = [
        makeRule({ fieldApiName: 'Astreinte__c', method: 'fake', fieldType: 'phone' }),
      ];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);

      for (const record of records) expect(record.Astreinte__c).toMatch(/^\+3363998\d{4}$/);
    });

    it('empties a picklist whatever the method, rather than make up a value it refuses', () => {
      for (const method of ['fake', 'hash', 'mask', 'redact', 'shuffle'] as const) {
        const records = [{ Id: '003xx000001', GenderIdentity: 'Female', Interests__c: 'A;B' }];
        const rules = [
          makeRule({ fieldApiName: 'GenderIdentity', method, fieldType: 'picklist' }),
          makeRule({ fieldApiName: 'Interests__c', method, fieldType: 'multipicklist' }),
        ];

        anonymizer.anonymize(records, rules, 'Contact' as ApiName);

        expect(records[0]).toEqual({ Id: '003xx000001', GenderIdentity: null, Interests__c: null });
      }
    });

    it('empties a date or a datetime whatever the method, rather than write a text the target refuses', () => {
      for (const method of ['fake', 'hash', 'mask', 'redact', 'age_band', 'generalize'] as const) {
        const records = [
          {
            Id: '003xx000001',
            Birth_Date__c: '1980-04-02',
            Spouse_Birth_Date__c: '1982-07-14T09:00:00.000+0000',
          },
        ];
        const rules = [
          makeRule({ fieldApiName: 'Birth_Date__c', method, fieldType: 'date' }),
          makeRule({ fieldApiName: 'Spouse_Birth_Date__c', method, fieldType: 'DateTime' }),
        ];

        anonymizer.anonymize(records, rules, 'Contact' as ApiName);

        expect(records[0], method).toEqual({
          Id: '003xx000001',
          Birth_Date__c: null,
          Spouse_Birth_Date__c: null,
        });
      }
    });

    it('unticks a checkbox whatever the method, where the target refuses a text', () => {
      for (const method of ['fake', 'hash', 'mask', 'nullify', 'redact', 'constant'] as const) {
        const records = [
          { Id: '003xx000001', Disability__c: true },
          { Id: '003xx000002', Disability__c: false },
        ];
        const rules = [makeRule({ fieldApiName: 'Disability__c', method, fieldType: 'boolean' })];

        anonymizer.anonymize(records, rules, 'Contact' as ApiName);

        expect(records, method).toEqual([
          { Id: '003xx000001', Disability__c: false },
          { Id: '003xx000002', Disability__c: false },
        ]);
      }
    });

    it('leaves the token of a rule that does not say its field type, as Forge sends them', () => {
      const records = [{ Id: '003xx000001', Backup_Email__c: 'ops@source.test' }];
      const rules = [makeRule({ fieldApiName: 'Backup_Email__c', method: 'fake' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);

      expect(records[0].Backup_Email__c).toMatch(/^fake_[0-9a-f]{8}$/);
    });

    it('writes the names of the persona into the fields named after a person’s, held to their length', () => {
      const ids = Array.from({ length: 300 }, (_, i) => `003xx0000${String(i).padStart(4, '0')}`);
      const records: Record<string, unknown>[] = ids.map((Id) => ({
        Id,
        FirstName: 'Jeanne',
        MiddleName: 'Odile',
        Prenom__c: 'Jeanne',
        Nom_de_famille__c: 'Martin',
        Nom__c: 'Martin',
        Guardian_Name__c: 'Paul Martin',
        Vorname__c: 'Jeanne',
        Company_Website__c: 'martin.test',
        Emergency_Contact_First_Name__c: 'Paul',
        Second_Prenom__c: 'Odile',
        First_Name_Code__c: 'JEA01',
      }));
      const text = (fieldApiName: string, fieldLength = 80) =>
        makeRule({ fieldApiName, method: 'fake', fieldType: 'string', fieldLength });

      anonymizer.anonymize(
        records,
        [
          text('FirstName', 40),
          text('MiddleName', 40),
          text('Prenom__c'),
          text('Nom_de_famille__c'),
          text('Nom__c'),
          text('Guardian_Name__c'),
          text('Vorname__c', 2),
          text('Company_Website__c'),
          text('Emergency_Contact_First_Name__c'),
          text('Second_Prenom__c'),
          text('First_Name_Code__c'),
        ],
        'Contact' as ApiName,
      );

      for (const record of records) {
        const { firstName, lastName } = registry.getPersona(String(record.Id));
        expect(record).toMatchObject({
          FirstName: firstName,
          MiddleName: expect.stringMatching(/^[A-Z][a-z]+$/),
          Prenom__c: firstName,
          Nom_de_famille__c: lastName,
          Nom__c: lastName,
          Guardian_Name__c: `${firstName} ${lastName}`,
          Vorname__c: firstName.slice(0, 2),
          Company_Website__c: expect.stringMatching(/^fake_[0-9a-f]{8}$/),
          Emergency_Contact_First_Name__c: firstName,
          Second_Prenom__c: expect.stringMatching(/^[A-Z][a-z]+$/),
          First_Name_Code__c: expect.stringMatching(/^fake_[0-9a-f]{8}$/),
        });
        expect(record.MiddleName).not.toBe(firstName);
        expect(record.Second_Prenom__c).not.toBe(firstName);
      }
      expect(new Set(records.map((r) => r.MiddleName)).size).toBeGreaterThan(50);
    });

    it('leaves the token in a name the org holds unique, which a hundred names would give twice', () => {
      const records = Array.from({ length: 300 }, (_, i) => ({
        Id: `003xx0000${String(i).padStart(4, '0')}`,
        Nom_de_famille__c: `Martin ${i}`,
      }));

      anonymizer.anonymize(
        records,
        [
          makeRule({
            fieldApiName: 'Nom_de_famille__c',
            method: 'fake',
            fieldType: 'string',
            unique: true,
          }),
        ],
        'Contact' as ApiName,
      );

      expect(new Set(records.map((r) => r.Nom_de_famille__c)).size).toBe(300);
      expect(records[0].Nom_de_famille__c).toMatch(/^fake_[0-9a-f]{8}$/);
    });

    it('draws the same middle name under the same salt, and leaves the token of a rule without a type', () => {
      const middle = (salt: string, fieldType?: string) => {
        const records = [{ Id: '003xx000001', MiddleName: 'Odile' }];
        const rule = makeRule({
          fieldApiName: 'MiddleName',
          method: 'fake',
          ...(fieldType === undefined ? {} : { fieldType }),
        });
        new SmartAnonymizer(undefined, salt).anonymize(records, [rule], 'Contact' as ApiName);
        return records[0].MiddleName;
      };

      expect(middle('salt-a', 'string')).toBe(middle('salt-a', 'string'));
      expect(middle('salt-a', 'string')).toMatch(/^[A-Z][a-z]+$/);
      expect(middle('salt-a')).toMatch(/^fake_[0-9a-f]{8}$/);
    });

    it('keys the unmapped-field fallback with the salt', () => {
      const rules = [makeRule({ fieldApiName: 'CustomField__c', method: 'fake' })];
      const withSaltA = [{ Id: '003xx000001', CustomField__c: 'secret data' }];
      const withSaltB = [{ Id: '003xx000001', CustomField__c: 'secret data' }];

      new SmartAnonymizer(undefined, 'salt-a').anonymize(withSaltA, rules, 'Contact' as ApiName);
      new SmartAnonymizer(undefined, 'salt-b').anonymize(withSaltB, rules, 'Contact' as ApiName);

      expect(withSaltA[0].CustomField__c).toMatch(/^fake_[0-9a-f]{8}$/);
      expect(withSaltA[0].CustomField__c).not.toBe(withSaltB[0].CustomField__c);
    });
  });

  describe('mask method', () => {
    it('masks all but last 4 characters', () => {
      const records = [{ Id: '001', Email: 'john@example.com' }];
      const rules = [makeRule({ fieldApiName: 'Email', method: 'mask' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      const result = records[0].Email;

      expect(result).toHaveLength('john@example.com'.length);
      expect(result.slice(-4)).toBe('.com');
      expect(result.slice(0, -4)).toBe('*'.repeat('john@example.com'.length - 4));
    });

    it('fully masks short values (<=4 chars)', () => {
      const records = [{ Id: '001', FirstName: 'Jo' }];
      const rules = [makeRule({ fieldApiName: 'FirstName', method: 'mask' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0].FirstName).toBe('**');
    });
  });

  describe('hash method', () => {
    it('returns a hex string', () => {
      const records = [{ Id: '001', Email: 'test@test.com' }];
      const rules = [makeRule({ fieldApiName: 'Email', method: 'hash' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0].Email).toMatch(/^[0-9a-f]{8,}$/);
    });

    it('produces same hash for same input', () => {
      const records1 = [{ Id: '001', Email: 'test@test.com' }];
      const records2 = [{ Id: '002', Email: 'test@test.com' }];
      const rules = [makeRule({ fieldApiName: 'Email', method: 'hash' })];

      anonymizer.anonymize(records1, rules, 'Contact' as ApiName);
      anonymizer.anonymize(records2, rules, 'Contact' as ApiName);
      expect(records1[0].Email).toBe(records2[0].Email);
    });
  });

  describe('nullify method', () => {
    it('returns null', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Email: 'test@test.com' }];
      const rules = [makeRule({ fieldApiName: 'Email', method: 'nullify' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['Email']).toBeNull();
    });
  });

  describe('redact method', () => {
    it('returns [REDACTED]', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Email: 'test@test.com' }];
      const rules = [makeRule({ fieldApiName: 'Email', method: 'redact' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['Email']).toBe('[REDACTED]');
    });
  });

  describe('shuffle method', () => {
    it('preserves the original length', () => {
      const original = 'Hello World 123';
      const records: Record<string, unknown>[] = [{ Id: '001', FirstName: original }];
      const rules = [makeRule({ fieldApiName: 'FirstName', method: 'shuffle' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect((records[0]['FirstName'] as string).length).toBe(original.length);
    });

    it('produces deterministic results for same input', () => {
      const records1: Record<string, unknown>[] = [{ Id: '001', FirstName: 'abcdef' }];
      const records2: Record<string, unknown>[] = [{ Id: '002', FirstName: 'abcdef' }];
      const rules = [makeRule({ fieldApiName: 'FirstName', method: 'shuffle' })];

      anonymizer.anonymize(records1, rules, 'Contact' as ApiName);
      anonymizer.anonymize(records2, rules, 'Contact' as ApiName);
      expect(records1[0]['FirstName']).toBe(records2[0]['FirstName']);
    });

    it('permutes differently under a different salt', () => {
      const rules = [makeRule({ fieldApiName: 'FirstName', method: 'shuffle' })];
      const withSaltA: Record<string, unknown>[] = [{ Id: '001', FirstName: 'abcdefghij' }];
      const withSaltB: Record<string, unknown>[] = [{ Id: '001', FirstName: 'abcdefghij' }];

      new SmartAnonymizer(registry, 'salt-a').anonymize(withSaltA, rules, 'Contact' as ApiName);
      new SmartAnonymizer(registry, 'salt-b').anonymize(withSaltB, rules, 'Contact' as ApiName);

      // A permutation seeded from the value alone is one anybody can recompute
      // from the anonymized output and run backwards; only the key stops that.
      expect(withSaltA[0]['FirstName']).not.toBe(withSaltB[0]['FirstName']);
    });
  });

  describe('truncate method', () => {
    it('keeps no plaintext prefix', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', FirstName: 'Alexander' }];
      const rules = [makeRule({ fieldApiName: 'FirstName', method: 'truncate' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      // Halving used to leave "Alex" — the opening characters of a name are the
      // identifying ones, and autopilot rules carry no length to honour.
      expect(records[0]['FirstName']).toBe('');
    });

    it('empties short values too', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', FirstName: 'A' }];
      const rules = [makeRule({ fieldApiName: 'FirstName', method: 'truncate' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['FirstName']).toBe('');
    });
  });

  describe('preserve_format method', () => {
    it('preserves digit/letter/separator patterns', () => {
      const original = '(555) 123-4567';
      const records: Record<string, unknown>[] = [{ Id: '001', Phone: original }];
      const rules = [makeRule({ fieldApiName: 'Phone', method: 'preserve_format' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      const result = records[0]['Phone'] as string;

      expect(result).toHaveLength(original.length);
      // Check separators preserved at same positions
      expect(result[0]).toBe('(');
      expect(result[4]).toBe(')');
      expect(result[5]).toBe(' ');
      expect(result[9]).toBe('-');
      // Check digits replaced with digits
      expect(result[1]).toMatch(/[0-9]/);
      expect(result[2]).toMatch(/[0-9]/);
    });

    it('replaces uppercase with uppercase and lowercase with lowercase', () => {
      const original = 'Ab1';
      const records: Record<string, unknown>[] = [{ Id: '001', FirstName: original }];
      const rules = [makeRule({ fieldApiName: 'FirstName', method: 'preserve_format' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      const result = records[0]['FirstName'] as string;

      expect(result[0]).toMatch(/[A-Z]/);
      expect(result[1]).toMatch(/[a-z]/);
      expect(result[2]).toMatch(/[0-9]/);
    });

    it.each([
      ['Иванов', /^[A-Z][a-z]{5}$/],
      ['李小龙', /^[a-z]{3}$/],
      ['Émilie Müller', /^[A-Z][a-z]{5} [A-Z][a-z]{5}$/],
      ['E\u0301milie', /^[A-Z][a-z]{5}$/],
      ['٠١٢-٣٤٥', /^\d{3}-\d{3}$/],
      // A letter outside the basic plane is one letter, not two halves kept.
      ['𠮷野', /^[a-z]{2}$/],
    ])('replaces the letters and digits of any script: %s', (value, written) => {
      const records: Record<string, unknown>[] = [{ Id: '001', FirstName: value }];
      const rules = [makeRule({ fieldApiName: 'FirstName', method: 'preserve_format' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);

      expect(records[0]['FirstName']).toMatch(written);
    });

    it('gives the same output for the same salt', () => {
      const rules = [makeRule({ fieldApiName: 'Phone', method: 'preserve_format' })];
      const first: Record<string, unknown>[] = [{ Id: '001', Phone: '+33 6 12 34 56 78' }];
      const second: Record<string, unknown>[] = [{ Id: '002', Phone: '+33 6 12 34 56 78' }];

      new SmartAnonymizer(registry, 'salt-a').anonymize(first, rules, 'Contact' as ApiName);
      new SmartAnonymizer(registry, 'salt-a').anonymize(second, rules, 'Contact' as ApiName);

      expect(second[0]['Phone']).toBe(first[0]['Phone']);
    });

    it('gives different output under two salts', () => {
      // Seeded from the value alone, the output is a public function of the
      // phone number: anyone can run the candidates through it and confirm one.
      const rules = [makeRule({ fieldApiName: 'Phone', method: 'preserve_format' })];
      const withSaltA: Record<string, unknown>[] = [{ Id: '001', Phone: '+33 6 12 34 56 78' }];
      const withSaltB: Record<string, unknown>[] = [{ Id: '001', Phone: '+33 6 12 34 56 78' }];

      new SmartAnonymizer(registry, 'salt-a').anonymize(withSaltA, rules, 'Contact' as ApiName);
      new SmartAnonymizer(registry, 'salt-b').anonymize(withSaltB, rules, 'Contact' as ApiName);

      expect(withSaltA[0]['Phone']).toMatch(/^\+\d\d \d \d\d \d\d \d\d \d\d$/);
      expect(withSaltA[0]['Phone']).not.toBe(withSaltB[0]['Phone']);
    });
  });

  describe('age_band method', () => {
    it('returns decade range for a valid date', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Birthdate: '1985-06-15' }];
      const rules = [makeRule({ fieldApiName: 'Birthdate', method: 'age_band' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['Birthdate']).toBe('1980-1989');
    });

    it('returns Unknown for invalid date', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Birthdate: 'not-a-date' }];
      const rules = [makeRule({ fieldApiName: 'Birthdate', method: 'age_band' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['Birthdate']).toBe('Unknown');
    });

    it('handles year 2000 correctly', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Birthdate: '2003-01-01' }];
      const rules = [makeRule({ fieldApiName: 'Birthdate', method: 'age_band' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['Birthdate']).toBe('2000-2009');
    });
  });

  describe('generalize method', () => {
    it('keeps only domain for email values', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Email: 'john.doe@company.com' }];
      const rules = [makeRule({ fieldApiName: 'Email', method: 'generalize' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['Email']).toBe('***@company.com');
    });

    it('masks phone numbers keeping prefix', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Phone: '+1-555-123-4567' }];
      const rules = [makeRule({ fieldApiName: 'Phone', method: 'generalize' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['Phone']).toBe('+1--***');
    });

    it('reduces address to first word for street fields', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', MailingStreet: '123 Main Street' }];
      const rules = [makeRule({ fieldApiName: 'MailingStreet', method: 'generalize' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['MailingStreet']).toBe('123');
    });

    it('truncates multi-word generic values', () => {
      const records: Record<string, unknown>[] = [
        { Id: '001', Description: 'Some detailed description' },
      ];
      const rules = [makeRule({ fieldApiName: 'Description', method: 'generalize' })];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);
      expect(records[0]['Description']).toBe('Some ...');
    });
  });

  describe('a value in any script', () => {
    const written = (
      method: AnonymizationRule['method'],
      value: string,
      fieldApiName = 'Nickname__c',
      salt = 'salt',
    ): unknown => {
      const records: Record<string, unknown>[] = [{ Id: '001', [fieldApiName]: value }];
      const rules = [makeRule({ fieldApiName, method })];
      new SmartAnonymizer(registry, salt).anonymize(records, rules, 'Contact' as ApiName);
      return records[0][fieldApiName];
    };

    it('never comes back as it was read from Shuffle or Preserve format', () => {
      for (let i = 0; i < 100; i++) {
        for (const value of ['李', 'Юлия', 'é', 'Li', '7']) {
          for (const method of ['shuffle', 'preserve_format'] as const) {
            const drawn = String(written(method, value, 'Nickname__c', `salt-${i}`));
            expect(drawn, `${method} ${value}`).not.toBe(value);
            // Without its accent, it is the letter still.
            if (value === 'é') expect(drawn).not.toBe('e');
          }
        }
      }
    });

    it('is generalized to its first word where its script puts no space between two', () => {
      expect(written('generalize', '東京都千代田区丸の内1-1', 'MailingStreet')).toMatch(
        /^東京都?$/,
      );
      expect(written('generalize', '山田太郎')).toBe('山田 ...');
      expect(written('generalize', '李')).toBe('*');
      // As they were: a city is what this method keeps of an address.
      expect(written('generalize', 'Paris', 'MailingCity')).toBe('Paris');
      expect(written('generalize', 'Rosewood')).toBe('Rose');
    });

    it('is a phone number in the digits of any script', () => {
      expect(written('generalize', '\u0660\u0666\u0661\u0662\u0663\u0664\u0665\u0666')).toBe(
        '\u0660\u0666\u0661-***',
      );
    });

    it('keeps whole characters at the end of a mask', () => {
      expect(written('mask', '野口𠮷野屋')).toBe('*口𠮷野屋');
    });
  });

  describe('batch anonymization', () => {
    it('applies correct rules per object', () => {
      const records: Record<string, unknown>[] = [
        { Id: '001', Email: 'john@test.com', FirstName: 'John' },
        { Id: '002', Email: 'jane@test.com', FirstName: 'Jane' },
      ];
      const rules = [
        makeRule({ objectApiName: 'Contact' as ApiName, fieldApiName: 'Email', method: 'redact' }),
        makeRule({ objectApiName: 'Account' as ApiName, fieldApiName: 'Name', method: 'redact' }),
      ];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);

      expect(records[0]['Email']).toBe('[REDACTED]');
      expect(records[1]['Email']).toBe('[REDACTED]');
      // FirstName not targeted by any Contact rule
      expect(records[0]['FirstName']).toBe('John');
    });

    it('skips records with null/undefined values', () => {
      const records: Record<string, unknown>[] = [
        { Id: '001', Email: null, Phone: undefined, FirstName: 'John' },
      ];
      const rules = [
        makeRule({ fieldApiName: 'Email', method: 'redact' }),
        makeRule({ fieldApiName: 'Phone', method: 'redact' }),
        makeRule({ fieldApiName: 'FirstName', method: 'redact' }),
      ];

      anonymizer.anonymize(records, rules, 'Contact' as ApiName);

      expect(records[0]['Email']).toBeNull();
      expect(records[0]['Phone']).toBeUndefined();
      expect(records[0]['FirstName']).toBe('[REDACTED]');
    });

    it('returns records unchanged when no rules match the object', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Email: 'john@test.com' }];
      const rules = [
        makeRule({ objectApiName: 'Account' as ApiName, fieldApiName: 'Email', method: 'redact' }),
      ];

      const result = anonymizer.anonymize(records, rules, 'Contact' as ApiName);

      expect(result[0]['Email']).toBe('john@test.com');
    });

    it('returns records unchanged when rules array is empty', () => {
      const records: Record<string, unknown>[] = [{ Id: '001', Email: 'john@test.com' }];

      const result = anonymizer.anonymize(records, [], 'Contact' as ApiName);
      expect(result[0]['Email']).toBe('john@test.com');
    });
  });

  describe('a field the org holds unique', () => {
    /** The identity numbers a run writes over `count` of them, all of the same last four. */
    const written = (
      count: number,
      over: Partial<AnonymizationRule>,
      read: (n: number) => unknown = (n) => `P${String(n).padStart(6, '0')}-0042`,
    ): unknown[] =>
      new SmartAnonymizer(undefined, 'salt')
        .anonymize(
          Array.from({ length: count }, (_, n) => ({ Id: `003${n}`, Passport__c: read(n) })),
          [
            makeRule({
              fieldApiName: 'Passport__c',
              fieldType: 'string',
              fieldLength: 20,
              unique: true,
              ...over,
            }),
          ],
          'Contact' as ApiName,
        )
        .map((row) => row.Passport__c);

    // 200 records are a call, 2,000 a batch of the Bulk API.
    it.each([200, 2000])(
      'takes no value twice over %s records, whatever the method, and never the one it held',
      (count) => {
        for (const method of [
          'fake',
          'mask',
          'hash',
          'redact',
          'shuffle',
          'preserve_format',
          'age_band',
          'generalize',
        ] as const) {
          const values = written(count, { method });
          expect(new Set(values.map((v) => String(v).toLowerCase())).size, method).toBe(count);
          expect(
            values.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 20),
            method,
          ).toBe(true);
        }
      },
    );

    it('takes a digest cut to a few characters for no two records', () => {
      const values = written(2000, { method: 'hash', fieldLength: 5 });
      expect(new Set(values).size).toBe(2000);
    });

    it('takes a value of its own in place of nothing where the org requires it, a number too', () => {
      const texts = written(200, { method: 'nullify', required: true });
      expect(new Set(texts).size).toBe(200);
      const cut = written(200, { method: 'truncate', required: true });
      expect(new Set(cut).size).toBe(200);
      expect(cut).not.toContain('');

      const numbers = written(
        200,
        { method: 'nullify', required: true, fieldType: 'double', fieldLength: undefined },
        (n) => 10_000_000 + n,
      );
      expect(new Set(numbers).size).toBe(200);
      expect(numbers.every((v) => typeof v === 'number' && String(v).length === 8)).toBe(true);
    });

    it('repeats as its method writes it where the org lets it', () => {
      expect(new Set(written(200, { method: 'redact', unique: undefined }))).toEqual(
        new Set(['[REDACTED]']),
      );
      expect(new Set(written(200, { method: 'truncate' }))).toEqual(new Set(['']));
    });
  });

  describe('constructor', () => {
    it('creates its own PersonaRegistry if none provided', () => {
      const anon = new SmartAnonymizer();
      expect(anon.getPersonaRegistry()).toBeInstanceOf(PersonaRegistry);
    });

    it('uses provided PersonaRegistry', () => {
      const reg = new PersonaRegistry();
      const anon = new SmartAnonymizer(reg);
      expect(anon.getPersonaRegistry()).toBe(reg);
    });
  });
});
