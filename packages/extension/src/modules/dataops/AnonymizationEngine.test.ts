import { createHmac } from 'node:crypto';

import { describe, it, expect, beforeEach } from 'vitest';
import { AnonymizationEngine, MissingHashSaltError } from './AnonymizationEngine';
import type { DataOpsAnonymizationRule } from '@sandforge/shared';
import { isFictional } from '../../test/numberFields';

function createMaskRule(field: string): DataOpsAnonymizationRule {
  return {
    objectApiName: 'Contact',
    fieldApiName: field,
    method: 'mask',
    config: { maskChar: '*', maskStart: 0, maskEnd: 5 },
  };
}

describe('AnonymizationEngine', () => {
  let engine: AnonymizationEngine;

  beforeEach(() => {
    engine = new AnonymizationEngine();
  });

  describe('anonymize', () => {
    it('should apply mask rules to matching fields', () => {
      const records = [{ Email: 'test@example.com', Name: 'Alice' }];
      const rules: DataOpsAnonymizationRule[] = [createMaskRule('Email')];

      const result = engine.anonymize(records, rules);

      expect(result[0]['Email']).toBe('*****example.com');
      expect(result[0]['Name']).toBe('Alice');
    });

    it('leaves the last characters a mask rule keeps, and masks a value no longer than those whole', () => {
      const keepLastFour: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Phone',
        method: 'mask',
        config: { maskKeepLast: 4 },
      };

      const result = engine.anonymize(
        [{ Phone: '(555) 010-4477' }, { Phone: '4477' }, { Phone: '12' }],
        [keepLastFour],
      );

      expect(result.map((r) => r['Phone'])).toEqual(['**********4477', '****', '**']);
    });

    it('should not mutate original records', () => {
      const records = [{ Email: 'test@example.com' }];
      const rules: DataOpsAnonymizationRule[] = [createMaskRule('Email')];

      engine.anonymize(records, rules);

      expect(records[0]['Email']).toBe('test@example.com');
    });

    it('should handle multiple rules', () => {
      const records = [{ Email: 'test@example.com', Phone: '555-1234' }];
      const rules: DataOpsAnonymizationRule[] = [createMaskRule('Email'), createMaskRule('Phone')];

      const result = engine.anonymize(records, rules);

      expect(result[0]['Email']).toBe('*****example.com');
      expect(result[0]['Phone']).toBe('*****234');
    });

    it('should skip fields not present in the record', () => {
      const records = [{ Name: 'Bob' }];
      const rules: DataOpsAnonymizationRule[] = [createMaskRule('Email')];

      const result = engine.anonymize(records, rules);

      expect(result[0]['Name']).toBe('Bob');
      expect(result[0]['Email']).toBeUndefined();
    });
  });

  describe('applyRule', () => {
    it('should handle nullify rule type', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'BirthDate',
        method: 'nullify',
        config: {},
      };
      expect(engine.applyRule('1990-01-01', rule)).toBeNull();
    });

    it('should handle constant rule type', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Status',
        method: 'constant',
        config: { constantValue: 'REDACTED' },
      };
      expect(engine.applyRule('Active', rule)).toBe('REDACTED');
    });

    it('should produce a real HMAC-SHA256, not a value merely labelled sha256', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'SSN',
        method: 'hash',
        config: { hashAlgorithm: 'sha256', hashSalt: 'salt' },
      };
      // Computed independently: asserting only on the `sha256:` prefix is what
      // let a 32-bit hashCode ship under a cryptographic label.
      const expected = createHmac('sha256', 'salt')
        .update('123-45-6789')
        .digest('hex')
        .slice(0, 32);
      expect(engine.applyRule('123-45-6789', rule)).toBe(`sha256:${expected}`);
    });

    it('should be deterministic for the same value and salt', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'SSN',
        method: 'hash',
        config: { hashAlgorithm: 'sha256', hashSalt: 'salt' },
      };
      // Foreign keys only keep joining if the same input maps to the same output.
      expect(engine.applyRule('123-45-6789', rule)).toBe(engine.applyRule('123-45-6789', rule));
    });

    it('should produce a different digest under a different salt', () => {
      const base = { objectApiName: 'Contact', fieldApiName: 'SSN', method: 'hash' as const };
      const a = engine.applyRule('123-45-6789', {
        ...base,
        config: { hashAlgorithm: 'sha256', hashSalt: 'salt-a' },
      });
      const b = engine.applyRule('123-45-6789', {
        ...base,
        config: { hashAlgorithm: 'sha256', hashSalt: 'salt-b' },
      });
      expect(a).not.toBe(b);
    });

    it('hashes an address into an address at a domain that receives no mail', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Email',
        method: 'hash',
        config: { hashSalt: 'salt' },
      };
      // An Email field refuses `sha256:…`, and the org then keeps the whole
      // record as it was, real name and phone included.
      const expected = createHmac('sha256', 'salt')
        .update('ada@example.org')
        .digest('hex')
        .slice(0, 32);
      expect(engine.applyRule('ada@example.org', rule)).toBe(`sha256-${expected}@example.invalid`);
    });

    it('keeps the labelled digest for a value that is not an address', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Description',
        method: 'hash',
        config: { hashSalt: 'salt' },
      };
      expect(engine.applyRule('met at the fair', rule)).toMatch(/^sha256:[0-9a-f]{32}$/);
      expect(engine.applyRule('write to me @ home', rule)).toMatch(/^sha256:[0-9a-f]{32}$/);
    });

    it('should refuse to hash without a salt rather than emit a reversible digest', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'SSN',
        method: 'hash',
        config: { hashAlgorithm: 'sha256' },
      };
      expect(() => engine.applyRule('123-45-6789', rule)).toThrow(MissingHashSaltError);
    });

    it('makes up an email at a domain that receives no mail, as a hash does', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Email',
        method: 'fake',
        config: { fakerMethod: 'internet.email', fakerLocale: 'en' },
      };
      const result = engine.applyRule('real@example.com', rule);
      // A fake email has to be an email, or the anonymized org fails the
      // validation rules the real one passed — and one at `example.com`, a
      // domain that resolves, is one the masked org's mail can still be sent to.
      expect(String(result)).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/);
    });

    it('makes up as many names and addresses as there are contacts in one run', () => {
      // 1 220 contacts on a Developer Edition were masked out of four hundred
      // names, so contacts shared a name and an address.
      const records = Array.from({ length: 1220 }, (_, i) => ({
        Id: `003xx${String(i).padStart(10, '0')}`,
        FirstName: 'Ada',
        LastName: 'Lovelace',
        Email: 'ada@mail.test',
      }));
      const rules: DataOpsAnonymizationRule[] = [
        { objectApiName: 'Contact', fieldApiName: 'FirstName', method: 'fake', config: {} },
        { objectApiName: 'Contact', fieldApiName: 'LastName', method: 'fake', config: {} },
        { objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} },
      ];
      const masked = engine.anonymize(records, rules);
      expect(new Set(masked.map((r) => `${String(r.FirstName)} ${String(r.LastName)}`)).size).toBe(
        1220,
      );
      expect(new Set(masked.map((r) => r.Email)).size).toBe(1220);
    });

    it('gives no record of a sandbox masked before the name, the company or the city it already holds', () => {
      const fields = ['FirstName', 'LastName', 'Company', 'City'];
      const rules: DataOpsAnonymizationRule[] = fields.map((fieldApiName) => ({
        objectApiName: 'Lead',
        fieldApiName,
        method: 'fake',
        config: {},
      }));
      const once = new AnonymizationEngine(undefined, 'first-window').anonymize(
        Array.from({ length: 1000 }, (_, i) => ({
          Id: `00Qxx${String(i).padStart(10, '0')}`,
          FirstName: 'Ada',
          LastName: 'Lovelace',
          Company: 'Analytical Engines',
          City: 'Realtown',
        })),
        rules,
      );
      const twice = new AnonymizationEngine(undefined, 'next-window').anonymize(once, rules);

      for (const field of fields) {
        expect(
          twice.filter((row, at) => row[field] === once[at]?.[field]),
          field,
        ).toHaveLength(0);
      }
    });

    it('makes up a first and a last name for a technician’s Name, and a company for an account’s', () => {
      const named = (objectApiName: string): unknown =>
        engine.anonymize(
          [{ Id: '0Hnxx0000000001', Name: 'Jeanne Martinez' }],
          [{ objectApiName, fieldApiName: 'Name', method: 'fake', config: {} }],
        )[0]?.Name;

      const person = named('ServiceResource');
      const [firstName, lastName] = String(person).split(' ');
      const again = engine.anonymize(
        [{ Id: '0Hnxx0000000001', FirstName: 'Jeanne', LastName: 'Martinez' }],
        [
          { objectApiName: 'Contact', fieldApiName: 'FirstName', method: 'fake', config: {} },
          { objectApiName: 'Contact', fieldApiName: 'LastName', method: 'fake', config: {} },
        ],
      )[0];
      expect(again).toMatchObject({ FirstName: firstName, LastName: lastName });
      expect(named('Account')).not.toBe(person);
    });

    it('gives a value masked on its own, with no record, another than itself', () => {
      const names = new AnonymizationEngine(undefined, 'some-key');
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'LastName',
        method: 'fake',
        config: {},
      };
      let name: unknown = 'Lovelace';
      for (let i = 0; i < 1000; i++) {
        const next = names.applyRule(name, rule);
        expect(next).not.toBe(name);
        name = next;
      }
    });

    it('makes up no name or address twice across a run and an engine that carries on from it', () => {
      // A masking run stopped after 2 000 contacts, then resumed in a new
      // engine — of the same window, or of the next, with another key.
      const people = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({
          Id: `003xx${String(from + i).padStart(10, '0')}`,
          FirstName: 'Ada',
          LastName: 'Lovelace',
          Email: 'ada@mail.test',
        }));
      const rules: DataOpsAnonymizationRule[] = ['FirstName', 'LastName', 'Email'].map(
        (fieldApiName) => ({ objectApiName: 'Contact', fieldApiName, method: 'fake', config: {} }),
      );
      for (const resumeKey of ['window-key', 'next-window-key']) {
        const run = new AnonymizationEngine(undefined, 'window-key');
        const first = run.anonymize(people(0, 2000), rules);
        const resume = new AnonymizationEngine(undefined, resumeKey);
        expect(resume.continueFrom(run.namesGiven())).toBe(true);
        const second = resume.anonymize(people(2000, 500), rules);

        const all = [...first, ...second];
        expect(new Set(all.map((r) => `${String(r.FirstName)} ${String(r.LastName)}`)).size).toBe(
          2500,
        );
        expect(new Set(all.map((r) => r.Email)).size).toBe(2500);
      }
    });

    it('writes over the names of a record what it drew ahead for them, slices later and in an engine that carries on', () => {
      const rules: DataOpsAnonymizationRule[] = ['FirstName', 'LastName'].map((fieldApiName) => ({
        objectApiName: 'Contact',
        fieldApiName,
        method: 'fake',
        config: {},
      }));
      const contacts = Array.from({ length: 300 }, (_, i) => ({
        Id: `003xx${String(i).padStart(10, '0')}`,
        FirstName: 'Ada',
        LastName: 'Lovelace',
      }));
      const run = new AnonymizationEngine(undefined, 'window-key');
      const ahead = contacts.map((contact) => run.anonymizeAhead(contact, rules));
      run.forgetRecords();

      expect(run.anonymize(contacts, rules)).toEqual(ahead);
      const resume = new AnonymizationEngine(undefined, 'next-window-key');
      expect(resume.continueFrom(run.namesGiven())).toBe(true);
      expect(resume.anonymize(contacts, rules)).toEqual(ahead);
    });

    it('writes over the name of an account what it drew ahead for a text, slices later and in an engine that carries on', () => {
      const rules: DataOpsAnonymizationRule[] = [
        { objectApiName: 'Account', fieldApiName: 'Name', method: 'fake', config: {} },
      ];
      const slices = Array.from({ length: 6 }, (_, slice) =>
        Array.from({ length: 500 }, (_, i) => ({
          Id: `001xx${String(slice * 500 + i).padStart(10, '0')}`,
          Name: `Quorvath ${slice * 500 + i} SARL`,
        })),
      );
      const run = new AnonymizationEngine(undefined, 'window-key');
      const ahead = slices.flatMap((slice) => {
        const drawn = slice.map((account) => run.anonymizeAhead(account, rules));
        run.forgetRecords();
        return drawn;
      });
      const resume = new AnonymizationEngine(undefined, 'next-window-key');
      expect(resume.continueFrom(run.namesGiven())).toBe(true);

      for (const engine of [run, resume]) {
        const own = slices.flatMap((slice) => engine.anonymize(slice, rules));
        expect(own.filter(({ Name }, at) => Name !== ahead[at]!.Name)).toEqual([]);
      }
    });

    it('refuses to carry on from anything an engine did not write', () => {
      expect(engine.continueFrom('{"names":[]}')).toBe(false);
    });

    it('makes up an address for an address in a field the persona does not name', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Secondary_Email__c',
        method: 'fake',
        config: {},
      };
      // `fake_…` is no address: an Email field refuses it, and the org keeps
      // the whole record as it was, its name and phone included.
      const result = String(engine.applyRule('ada.lovelace@mail.test', rule));
      expect(result).toMatch(/^fake-[0-9a-f]{8}@example\.invalid$/);
      // Nothing of the original: 'ada' is no test of it, the eight hex digits
      // spelling it about once in 700 runs (fake-b3c8ada8 on a CI runner).
      expect(result).not.toContain('lovelace');
      expect(result).not.toContain('mail.test');
    });

    describe('the addresses of a run', () => {
      const fake = (objectApiName: string, fieldApiName: string): DataOpsAnonymizationRule => ({
        objectApiName,
        fieldApiName,
        method: 'fake',
        config: {},
      });
      const masked = (
        by: AnonymizationEngine,
        rules: DataOpsAnonymizationRule[],
        record: Record<string, unknown>,
        lengths?: ReadonlyMap<string, number>,
      ): Record<string, unknown> => by.anonymize([record], rules, lengths)[0];

      it('gives one address of the org one made-up address, in a list and in a text too', () => {
        const by = new AnonymizationEngine();
        const jane = masked(by, [fake('Contact', 'Email')], { Id: '003A', Email: 'jane@acme.com' });

        const met = masked(
          by,
          [
            fake('Case', 'SuppliedEmail'),
            fake('Case', 'Notify_Emails__c'),
            { ...fake('Case', 'Description'), method: 'redact' },
          ],
          {
            Id: '500A',
            SuppliedEmail: 'jane@acme.com',
            Notify_Emails__c: 'Jane <Jane@acme.com>, bob@acme.com',
            Description: 'Opened by jane@acme.com',
          },
        );

        expect(met['SuppliedEmail']).toBe(jane['Email']);
        const [first, second, ...rest] = String(met['Notify_Emails__c']).split('; ');
        expect(first).toBe(jane['Email']);
        expect(second).toMatch(/^fake-[0-9a-f]{8}@example\.invalid$/);
        expect(rest).toEqual([]);
        expect(met['Description']).toBe(`Opened by ${jane['Email']}`);
      });

      it('gives the person of an address met before them that address, whatever the order of the rules', () => {
        const by = new AnonymizationEngine();
        const met = masked(by, [fake('Case', 'SuppliedEmail')], {
          Id: '500A',
          SuppliedEmail: 'jane@acme.com',
        });
        const rules = [fake('Contact', 'Other_Email__c'), fake('Contact', 'Email')];
        const [jane, kim, same] = by.anonymize(
          [
            { Id: '003A', Email: 'jane@acme.com', Other_Email__c: null },
            { Id: '003B', Email: 'kim@acme.com', Other_Email__c: 'kim@acme.com' },
            { Id: '003C', Email: 'jane@acme.com' },
          ],
          rules,
        );
        expect(jane['Email']).toBe(met['SuppliedEmail']);
        expect(kim['Email']).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/);
        expect(kim['Other_Email__c']).toBe(kim['Email']);
        // Another record that shares the address keeps one of its own.
        expect(same['Email']).not.toBe(jane['Email']);
      });

      it('says in the texts of a record, and wherever the address is met next, the one the org took for the one refused', () => {
        const by = new AnonymizationEngine();
        const rules = [
          fake('Contact', 'Email'),
          { ...fake('Contact', 'Description'), method: 'redact' as const },
        ];
        const read = { Id: '003A', Email: 'jane@acme.com', Description: 'Write to Jane@acme.com' };
        const first = masked(by, rules, read);
        expect(first['Description']).toBe(`Write to ${String(first['Email'])}`);

        const taken = { ...first, Email: 'someone@example.test' };
        expect(by.textsBeside(read, taken, { rules })).toEqual({
          Description: 'Write to someone@example.test',
        });
        const met = masked(by, [fake('Case', 'SuppliedEmail')], {
          Id: '500A',
          SuppliedEmail: 'jane@acme.com',
        });
        expect(met['SuppliedEmail']).toBe('someone@example.test');
      });

      it('gives a person named ahead of their turn the address their record then takes', () => {
        const by = new AnonymizationEngine();
        const rules = [fake('Contact', 'Email')];
        const text = masked(by, [{ ...fake('Case', 'Description'), method: 'redact' }], {
          Id: '500A',
          Description: 'jane@acme.com',
        });
        const record = { Id: '003A', Email: 'jane@acme.com' };
        const ahead = by.anonymizeAhead(record, rules);
        by.forgetRecords();
        expect(ahead['Email']).toBe(text['Description']);
        expect(masked(by, rules, record)['Email']).toBe(ahead['Email']);
      });

      it.each([
        [
          'hash',
          { hashSalt: 'salt', hashAlgorithm: 'sha256' as const },
          /^sha256-[0-9a-f]{32}@example\.invalid$/,
        ],
        ['preserve_format', {}, /^x+@example\.invalid$/],
      ] as const)(
        'writes an address for each of a list with %s, held to its field',
        (method, config, each) => {
          const rule = { ...fake('Case', 'Notify_Emails__c'), method, config };
          const by = new AnonymizationEngine();
          const value = 'jane@acme.com; bob@acme.com';
          const all = String(by.applyRule(value, rule)).split('; ');
          expect(all).toHaveLength(2);
          for (const one of all) expect(one).toMatch(each);
          expect(all[0]).toBe(by.applyRule('jane@acme.com', rule));
          expect(String(by.applyRule(value, rule, '', 30)).length).toBeLessThanOrEqual(30);
        },
      );

      it('writes one number for each a text named for a phone holds', () => {
        const by = new AnonymizationEngine();
        const rule = fake('Contact', 'Phones__c');
        expect(by.applyRule('0612345678 / 0711223344', rule)).toMatch(
          /^\+3363998\d{4}; \+3363998\d{4}$/,
        );
        expect(by.applyRule('0612345678', rule)).toMatch(/^fake_[0-9a-f]{8}$/);
        // Typed in the digits of another script: two numbers, never one for both.
        const [one, other] = String(by.applyRule('٠٥٠ ١٢٣ ٤٥٦٧ / ٠٥٥ ٧٦٥ ٤٣٢١', rule)).split('; ');
        for (const drawn of [one, other]) expect(drawn).toMatch(/^\+3363998\d{4}$/);
        expect(other).not.toBe(one);
      });

      it('leaves a text that holds no address, or is named for none, its token', () => {
        const by = new AnonymizationEngine();
        for (const [field, value] of [
          ['Email_Language__c', 'French'],
          ['Notes__c', 'Ask jane@acme.com or bob@acme.com'],
        ]) {
          expect(by.applyRule(value, fake('Contact', field)), field).toMatch(/^fake_[0-9a-f]{8}$/);
        }
      });
    });

    it('should not encode the original value length in a fake value', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Notes__c',
        method: 'fake',
        config: {},
      };
      // The old output was `fake_<method>_<locale>_<length>`: the character
      // count alone re-identifies a record inside a known population.
      expect(String(engine.applyRule('ab', rule))).toMatch(/^fake_[0-9a-f]{8}$/);
      expect(String(engine.applyRule('a'.repeat(200), rule))).toMatch(/^fake_[0-9a-f]{8}$/);
    });

    it('should draw every fake field of one record from the same persona', () => {
      const records = [
        { Id: '003xx000001', FirstName: 'Alexander', Email: 'alexander.hamilton@treasury.gov' },
      ];
      const rules: DataOpsAnonymizationRule[] = [
        { objectApiName: 'Contact', fieldApiName: 'FirstName', method: 'fake', config: {} },
        { objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} },
      ];

      const [result] = engine.anonymize(records, rules);

      const firstName = String(result['FirstName']).toLowerCase();
      expect(String(result['Email']).startsWith(`${firstName}.`)).toBe(true);
    });

    it('gives a record the same fake persona in two engines under the same key', () => {
      const records = [{ Id: '003xx000001', FirstName: 'Alexander', LastName: 'Hamilton' }];
      const rules: DataOpsAnonymizationRule[] = [
        { objectApiName: 'Contact', fieldApiName: 'FirstName', method: 'fake', config: {} },
        { objectApiName: 'Contact', fieldApiName: 'LastName', method: 'fake', config: {} },
      ];
      const run = (key: string) =>
        new AnonymizationEngine(undefined, key).anonymize(records, rules);

      expect(run('engine-key')).toEqual(run('engine-key'));
      const lastNames = new Set(
        Array.from({ length: 8 }, (_, k) => run(`key-${k}`)[0]['LastName']),
      );
      expect(lastNames.size).toBeGreaterThan(1);
    });

    it("gives a record the same fake persona in two engines under the rule's salt", () => {
      const records = [{ Id: '003xx000001', FirstName: 'Alexander', LastName: 'Hamilton' }];
      const salted = (hashSalt: string): DataOpsAnonymizationRule[] => [
        {
          objectApiName: 'Contact',
          fieldApiName: 'FirstName',
          method: 'fake',
          config: { hashSalt },
        },
        {
          objectApiName: 'Contact',
          fieldApiName: 'LastName',
          method: 'fake',
          config: { hashSalt },
        },
      ];
      // Each engine mints its own random instance key, so only the salt can
      // make the two agree.
      const run = (hashSalt: string) =>
        new AnonymizationEngine().anonymize(records, salted(hashSalt));

      expect(run('payroll-2026')).toEqual(run('payroll-2026'));
      const lastNames = new Set(
        Array.from({ length: 8 }, (_, k) => run(`salt-${k}`)[0]['LastName']),
      );
      expect(lastNames.size).toBeGreaterThan(1);
    });

    it('should keep no plaintext prefix when truncating', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Description',
        method: 'truncate',
        config: {},
      };
      // `slice(0, 3)` left "Lon" — the opening characters are the identifying
      // ones, and no configured length means keep nothing.
      expect(engine.applyRule('Long description text', rule)).toBe('');
    });

    it('should keep the last N characters when config.truncateLength is set', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Description',
        method: 'truncate',
        config: { truncateLength: 4 },
      };
      expect(engine.applyRule('Long description text', rule)).toBe('text');
    });

    it('keeps the first N characters when the rule asks for them, as a postal code cut to its region', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'MailingPostalCode',
        method: 'truncate',
        config: { truncateLength: 3, truncateKeep: 'first' },
      };
      expect(engine.applyRule('90210-1234', rule)).toBe('902');
      expect(engine.applyRule('75', rule)).toBe('75');
    });

    it('keeps nothing when asked for the first characters but given no length', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'MailingPostalCode',
        method: 'truncate',
        config: { truncateKeep: 'first' },
      };
      expect(engine.applyRule('90210', rule)).toBe('');
    });

    it('should handle preserve_format rule type', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Phone',
        method: 'preserve_format',
        config: {},
      };
      expect(engine.applyRule('555-1234', rule)).toBe('000-0000');
    });

    it.each([
      ['Иванов', 'xxxxxx'],
      ['李小龙', 'xxx'],
      ['Émilie Müller', 'xxxxxx xxxxxx'],
      // An accent written as a mark of its own goes with its letter.
      ['E\u0301milie', 'xxxxxx'],
      ['٠١٢-٣٤٥', '000-000'],
    ])('preserve_format keeps no letter and no digit of any script: %s', (value, written) => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'LastName',
        method: 'preserve_format',
        config: {},
      };
      expect(engine.applyRule(value, rule)).toBe(written);
    });

    it('preserve_format keeps the shape of the name of an address, at a domain that receives no mail', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Email',
        method: 'preserve_format',
        config: {},
      };
      // `xxx` is a real top-level domain: an address of the same shape could be someone's.
      expect(engine.applyRule('john.doe7@acme.com', rule)).toBe('xxxx.xxx0@example.invalid');
      expect(engine.applyRule('xxxx.xxx0@example.invalid', rule)).toBe('xxxx.xxx0@example.invalid');
    });

    it('preserve_format holds an address to the length of its field, so that the org does not refuse the record', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Login__c',
        method: 'preserve_format',
        config: {},
      };
      const written = (value: string, length: number): unknown =>
        engine.anonymize([{ Login__c: value }], [rule], new Map([['Login__c', length]]))[0]
          .Login__c;

      expect(written('jean.martin@acme.com', 20)).toBe('xxxx@example.invalid');
      // Too short for any address at that domain: the shape of what is before the @.
      // With the rest, `jo@acme.com` was written at `xxxx.xxx`, a domain anyone may own.
      expect(written('jean@a.fr', 12)).toBe('xxxx');
      expect(written('jo@acme.com', 12)).toBe('xx');
    });

    it('hash writes a shorter address, whole, where its field has no room for the digest', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Contact_Email__c',
        method: 'hash',
        config: { hashSalt: 'a salt' },
      };
      const written = (value: string, length: number): unknown =>
        engine.anonymize(
          [{ Contact_Email__c: value }],
          [rule],
          new Map([['Contact_Email__c', length]]),
        )[0].Contact_Email__c;

      expect(written('jo@b.example', 80)).toMatch(/^sha256-[0-9a-f]{32}@example\.invalid$/);
      expect(written('jo@b.example', 24)).toMatch(/^[0-9a-f]{8}@example\.invalid$/);
      expect(written('jo@b.example', 24)).not.toBe(written('al@b.example', 24));
    });

    it('should handle shuffle rule type', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Code',
        method: 'shuffle',
        config: {},
      };
      const result = engine.applyRule('ABCD', rule);
      expect(String(result)).toHaveLength(4);
    });

    it('should shuffle no value back to itself, one of a single character among them', () => {
      for (let i = 0; i < 100; i++) {
        const rule: DataOpsAnonymizationRule = {
          objectApiName: 'Contact',
          fieldApiName: 'LastName',
          method: 'shuffle',
          config: { hashSalt: `salt-${i}` },
        };
        for (const [value, shape] of [
          ['李', /^\p{Script=Han}$/u],
          ['Li', /^[A-Za-z]{2}$/],
          ['X', /^[A-Z]$/],
          ['77', /^\d{2}$/],
        ] as const) {
          const shuffled = engine.applyRule(value, rule);
          expect(shuffled).not.toBe(value);
          expect(shuffled).toMatch(shape);
          expect(engine.applyRule(value, rule)).toBe(shuffled);
        }
        expect(engine.applyRule('--', rule)).toBe('--');
        expect(engine.applyRule('𠮷野家', rule)).not.toMatch(/\p{Cs}/u);
      }
    });

    it('should keep whole characters at the end a mask or a truncation leaves', () => {
      const on = (method: 'mask' | 'truncate', config: DataOpsAnonymizationRule['config']) =>
        engine.applyRule('野口𠮷', {
          objectApiName: 'Contact',
          fieldApiName: 'LastName',
          method,
          config,
        });
      expect(on('mask', { maskKeepLast: 1 })).toBe('**𠮷');
      expect(on('truncate', { truncateLength: 1 })).toBe('𠮷');
    });

    it('should not shuffle by a fixed rotation anyone can undo', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Code',
        method: 'shuffle',
        config: { hashSalt: 'salt' },
      };
      // The old implementation rotated every value right by one character, so
      // the anonymized output was recovered by rotating it back.
      expect(engine.applyRule('ABCDEFGHIJ', rule)).not.toBe('JABCDEFGHI');
    });

    it('should produce a different permutation under a different salt', () => {
      const base = { objectApiName: 'Contact', fieldApiName: 'Code', method: 'shuffle' as const };
      const a = engine.applyRule('ABCDEFGHIJ', { ...base, config: { hashSalt: 'salt-a' } });
      const b = engine.applyRule('ABCDEFGHIJ', { ...base, config: { hashSalt: 'salt-b' } });
      expect(a).not.toBe(b);
    });

    it('should be deterministic for the same value and salt', () => {
      const rule: DataOpsAnonymizationRule = {
        objectApiName: 'Contact',
        fieldApiName: 'Code',
        method: 'shuffle',
        config: { hashSalt: 'salt' },
      };
      // Re-running the same extract must not produce a second, different value.
      expect(engine.applyRule('ABCDEFGHIJ', rule)).toBe(engine.applyRule('ABCDEFGHIJ', rule));
    });
  });

  describe('preview', () => {
    it('should only return the requested sample size', () => {
      const records = Array.from({ length: 10 }, (_, i) => ({
        Email: `user${i}@test.com`,
      }));
      const rules: DataOpsAnonymizationRule[] = [createMaskRule('Email')];

      const result = engine.preview(records, rules, 3);

      expect(result).toHaveLength(3);
    });

    it('should handle sampleSize larger than records', () => {
      const records = [{ Email: 'a@b.com' }];
      const rules: DataOpsAnonymizationRule[] = [createMaskRule('Email')];

      const result = engine.preview(records, rules, 100);

      expect(result).toHaveLength(1);
    });
  });

  describe('validateRules', () => {
    it('should return no errors for valid rules', () => {
      const rules: DataOpsAnonymizationRule[] = [createMaskRule('Email')];
      expect(engine.validateRules(rules)).toHaveLength(0);
    });

    it('should return error for mask rule without maskChar', () => {
      const rules: DataOpsAnonymizationRule[] = [
        {
          objectApiName: 'Contact',
          fieldApiName: 'Email',
          method: 'mask',
          config: {},
        },
      ];
      const errors = engine.validateRules(rules);
      expect(errors.some((e) => e.includes('maskChar'))).toBe(true);
    });

    it('should return error for hash rule without valid algorithm', () => {
      const rules: DataOpsAnonymizationRule[] = [
        {
          objectApiName: 'Contact',
          fieldApiName: 'SSN',
          method: 'hash',
          config: {},
        },
      ];
      const errors = engine.validateRules(rules);
      expect(errors.some((e) => e.includes('hashAlgorithm'))).toBe(true);
    });

    it('should return error for hash rule without a hashSalt', () => {
      const rules: DataOpsAnonymizationRule[] = [
        {
          objectApiName: 'Contact',
          fieldApiName: 'SSN',
          method: 'hash',
          config: { hashAlgorithm: 'sha256' },
        },
      ];
      const errors = engine.validateRules(rules);
      expect(errors.some((e) => e.includes('hashSalt'))).toBe(true);
    });
  });
});

describe('AnonymizationEngine — forgetting the people of a slice', () => {
  const fake = (field: string): DataOpsAnonymizationRule => ({
    objectApiName: 'Contact',
    fieldApiName: field,
    method: 'fake',
    config: {},
  });

  it('forgets the people drawn for the records masked, and still gives no name twice while names last', () => {
    const engine = new AnonymizationEngine(undefined, 'k'.repeat(64));
    const first = engine.anonymize(
      Array.from({ length: 50 }, (_, i) => ({ Id: `003a${i}`, FirstName: 'x', LastName: 'x' })),
      [fake('FirstName'), fake('LastName')],
    );
    expect(engine.peopleHeld()).toBe(50);

    engine.forgetRecords();
    expect(engine.peopleHeld()).toBe(0);

    const next = engine.anonymize(
      Array.from({ length: 50 }, (_, i) => ({ Id: `003b${i}`, FirstName: 'x', LastName: 'x' })),
      [fake('FirstName'), fake('LastName')],
    );
    const names = [...first, ...next].map((r) => `${String(r.FirstName)} ${String(r.LastName)}`);
    expect(new Set(names).size).toBe(100);
  });

  it('forgets the people of the registries a salted rule draws from too', () => {
    const engine = new AnonymizationEngine(undefined, 'k'.repeat(64));
    engine.anonymize(
      [{ Id: '003a1', FirstName: 'x' }],
      [{ ...fake('FirstName'), config: { hashSalt: 's'.repeat(64) } }],
    );
    expect(engine.peopleHeld()).toBe(1);

    engine.forgetRecords();

    expect(engine.peopleHeld()).toBe(0);
  });
});

describe('AnonymizationEngine — redact, in a text', () => {
  const rule = (
    field: string,
    method: DataOpsAnonymizationRule['method'],
  ): DataOpsAnonymizationRule => ({
    objectApiName: 'Contact',
    fieldApiName: field,
    method,
    config: {},
  });

  /** A contact as a run reads it. */
  const contact = {
    Id: '003000000000001AAA',
    FirstName: 'Jean',
    LastName: 'Dupont',
    Email: 'jean.dupont@mail.test',
    Phone: '+33 6 12 34 56 78',
    Description:
      'Met Jean Dupont at the fair; write to jean.dupont@mail.test or call 06 12 34 56 78. ' +
      'Wants the premium plan.',
  };

  /** The rules of a template that redacts the description, which it lists first. */
  const rules: DataOpsAnonymizationRule[] = [
    rule('Description', 'redact'),
    rule('FirstName', 'fake'),
    rule('LastName', 'fake'),
    rule('Email', 'fake'),
    { ...rule('Phone', 'mask'), config: { maskKeepLast: 4 } },
  ];

  const engine = (key = 'k'.repeat(64)): AnonymizationEngine =>
    new AnonymizationEngine(undefined, key);

  it('writes the record’s made-up name, address and masked phone into its description, and keeps the rest', () => {
    const [masked] = engine().anonymize([contact], rules);

    const name = `${String(masked.FirstName)} ${String(masked.LastName)}`;
    expect(masked.Description).toBe(
      `Met ${name} at the fair; write to ${String(masked.Email)} or call ${String(masked.Phone)}. ` +
        'Wants the premium plan.',
    );
    expect(String(masked.Description)).not.toMatch(/Jean|Dupont|mail\.test|12 34/);
  });

  it.each([
    ['Will', 'Müller', 'will muller called back', '{first} {last} called back'],
    ['Hope', 'de la Tour', 'DE LA TOUR hope: refund', '{last} {first}: refund'],
    ['Rémi', 'Lefèvre', 'vu remi lefevre', 'vu {first} {last}'],
  ])(
    'writes its made-up name over %s %s in its own description, however it is typed: %s',
    (FirstName, LastName, Description, expected) => {
      const [masked] = engine().anonymize(
        [{ ...contact, FirstName, LastName, Description }],
        rules,
      );
      expect(masked.Description).toBe(
        expected
          .replace('{first}', String(masked.FirstName))
          .replace('{last}', String(masked.LastName)),
      );
    },
  );

  it('reads a letter that holds no accent as it is typed, everything asked for, and as its field writes it by a template of rules', () => {
    const row = {
      ...contact,
      FirstName: 'Aylin',
      LastName: 'Yıldırım',
      Description: 'Aylin Yildirim called, AYLIN YILDIRIM aradı. Aylin Yıldırım: refund',
    };
    const [asRules] = engine().anonymize([row], rules);
    expect(asRules.Description).toBe(
      `${String(asRules.FirstName)} Yildirim called, ${String(asRules.FirstName)} YILDIRIM aradı. ` +
        `${String(asRules.FirstName)} ${String(asRules.LastName)}: refund`,
    );
    const [all] = new AnonymizationEngine(undefined, 'k'.repeat(64), true).anonymize([row], rules);
    const name = `${String(all.FirstName)} ${String(all.LastName)}`;
    expect(all.Description).toBe(`${name} called, ${name} aradı. ${name}: refund`);
  });

  it('writes the company of a lead in its title, named there without its legal form, and leaves a word of any text', () => {
    const lead = (Company: string, Title: string) => {
      const [masked] = engine().anonymize(
        [{ Id: '1', Company, Title }],
        [
          { ...rule('Title', 'redact'), objectApiName: 'Lead' },
          { ...rule('Company', 'fake'), objectApiName: 'Lead' },
        ],
      );
      return { title: masked.Title, company: String(masked.Company) };
    };
    const own = lead('Quorvath Reliures SARL', 'Gérante de Quorvath Reliures');
    expect(own.company).not.toContain('Quorvath');
    expect(own.title).toBe(`Gérante de ${own.company}`);
    expect(lead('Global SAS', 'Global account manager').title).toBe('Global account manager');
  });

  it('writes in the description what it wrote over a whole name: a full name, a spouse’s, the one a quote is for', () => {
    for (const [objectApiName, field] of [
      ['Contact', 'Full_Name__c'],
      ['Contact', 'Spouse_Name__c'],
      ['Case', 'Nom_du_client__c'],
      ['Quote', 'QuoteToName'],
      ['Order', 'ShippingName'],
    ]) {
      const [masked] = engine().anonymize(
        [{ Id: '1', [field]: 'Jane Quenneville', Notes__c: 'Rang Jane Quenneville back.' }],
        [
          { ...rule('Notes__c', 'redact'), objectApiName },
          { ...rule(field, 'fake'), objectApiName },
        ],
      );
      expect(masked[field], field).not.toBe('Jane Quenneville');
      expect(masked.Notes__c, field).toBe(`Rang ${String(masked[field])} back.`);
    }
  });

  it('takes its city out of the description, a word too, and leaves the word its first name is', () => {
    const [masked] = engine().anonymize(
      [
        {
          ...contact,
          FirstName: 'Rose',
          MailingCity: 'Paris',
          Description: 'the rose garden of the paris office',
        },
      ],
      [...rules, rule('MailingCity', 'fake')],
    );

    expect(masked.MailingCity).not.toBe('Paris');
    expect(masked.Description).toBe(`the rose garden of the ${String(masked.MailingCity)} office`);
  });

  it('leaves in the description the full name of a product, and what a rule wrote over a code', () => {
    const [masked] = engine().anonymize(
      [
        {
          Id: '1',
          Full_Name__c: 'Premium plan',
          Code__c: 'Premium',
          Notes__c: 'Premium plan sold.',
        },
      ],
      ['Notes__c', 'Full_Name__c', 'Code__c'].map((field) => ({
        ...rule(field, field === 'Notes__c' ? 'redact' : 'fake'),
        objectApiName: 'Product2',
      })),
    );
    expect(masked.Notes__c).toBe('Premium plan sold.');
  });

  it('writes the same text under the same key, and another under another', () => {
    const text = 'Copy to claire.martin@mail.test, mobile +44 7700 900123.';
    const redact = (key: string): unknown =>
      engine(key).anonymize(
        [{ Id: '003a1', Description: text }],
        [rule('Description', 'redact')],
      )[0].Description;

    const once = redact('k'.repeat(64));

    expect(once).toMatch(
      /^Copy to redacted-[0-9a-f]{8}@example\.invalid, mobile \+3363998\d{4}\.$/,
    );
    expect(redact('k'.repeat(64))).toBe(once);
    expect(redact('j'.repeat(64))).not.toBe(once);
  });

  it('keeps two redacted texts apart in a field the org holds unique', () => {
    const texts = Array.from({ length: 2_000 }, (_, i) => ({
      Id: `003${String(i).padStart(12, '0')}AAA`,
      Notes__c: `Call 06 12 ${String(100_000 + i).replace(/(\d\d)(\d\d)(\d\d)/, '$1 $2 $3')}`,
    }));
    const on = (takes: { unique?: true }): Set<unknown> => {
      const redacted = { ...rule('Notes__c', 'redact'), takes: { type: 'string', ...takes } };
      return new Set(
        engine()
          .anonymize(texts, [redacted])
          .map((row) => row.Notes__c),
      );
    };

    // The number made up is one of ten thousand.
    expect(on({}).size).toBeLessThan(texts.length);
    expect(on({ unique: true }).size).toBe(texts.length);
  });

  it('redacts a value handed alone, with what its patterns find', () => {
    expect(
      engine().applyRule('IBAN FR7630006000011234567890189 please', rule('Description', 'redact')),
    ).toBe('IBAN [IBAN] please');
  });

  it('leaves a text with nothing to redact, and a value that is no text, as they were', () => {
    const [masked] = engine().anonymize(
      [{ Id: '003a1', Description: 'Wants the premium plan.', NumberOfEmployees: 12 }],
      [rule('Description', 'redact'), rule('NumberOfEmployees', 'redact')],
    );

    expect(masked).toEqual({
      Id: '003a1',
      Description: 'Wants the premium plan.',
      NumberOfEmployees: 12,
    });
  });

  it('holds a redacted text to the length its describe gives, cut at a word', () => {
    // 40 characters as the org holds them, longer once the address is one under example.invalid.
    const text = `Call back ${'x'.repeat(20)} jo@ab.fr`;
    const redactOf = (lengths?: ReadonlyMap<string, number>): unknown =>
      engine().anonymize([{ Id: '003a1', Subject: text }], [rule('Subject', 'redact')], lengths)[0]
        .Subject;

    expect(String(redactOf()).length).toBeGreaterThan(40);
    expect(redactOf(new Map([['Subject', 40]]))).toBe(`Call back ${'x'.repeat(20)}`);
  });

  it('never cuts a text shorter than it was read from the field it goes back to', () => {
    // However the org counts the characters of what it held, the text fit there.
    const text = 'Prefers a call in the morning, after nine.';
    const [masked] = engine().anonymize(
      [{ Id: '003a1', Description: text }],
      [rule('Description', 'redact')],
      new Map([['Description', 20]]),
    );

    expect(masked.Description).toBe(text);
  });
});

describe('AnonymizationEngine — a lead’s address', () => {
  it('makes up a street, a city and a postal code for a lead, as for a contact’s mailing address', () => {
    const engine = new AnonymizationEngine(undefined, 'k'.repeat(64));
    const fake = (field: string): DataOpsAnonymizationRule => ({
      objectApiName: 'Lead',
      fieldApiName: field,
      method: 'fake',
      config: {},
    });

    const [lead] = engine.anonymize(
      [{ Id: '00Qa1', Street: '12 Harbour Row', City: 'Portwick', PostalCode: '04101' }],
      [fake('Street'), fake('City'), fake('PostalCode')],
    );

    expect(lead.Street).toMatch(/^\d+ [A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(lead.City).toMatch(/^[A-Z][a-z]+$/);
    expect(lead.PostalCode).toMatch(/^\d{5}$/);
  });
});

describe('AnonymizationEngine — whoever wrote in', () => {
  const fake = (objectApiName: string, fieldApiName: string): DataOpsAnonymizationRule => ({
    objectApiName,
    fieldApiName,
    method: 'fake',
    config: {},
  });
  const cases = [1, 2].map((n) => ({
    Id: `50000000000000${n}AAA`,
    SuppliedName: n === 1 ? 'Zoe Bell' : 'Bell, Zoe',
    SuppliedEmail: 'zoe.bell@mail.example',
  }));
  // The address first, as a template lists it: the name is drawn from the one read.
  const rules = ['SuppliedEmail', 'SuppliedName'].map((field) => fake('Case', field));

  it('is given one name on each of the cases and the emails they sent, everything asked for', () => {
    const engine = new AnonymizationEngine(undefined, 'k'.repeat(64), true);
    const [first, again] = engine.anonymize(cases, rules);
    const [email] = engine.anonymize(
      [{ Id: '02s000000000001AAA', FromName: 'Zoe', FromAddress: 'zoe.bell@mail.example' }],
      [fake('EmailMessage', 'FromAddress'), fake('EmailMessage', 'FromName')],
    );

    expect(first.SuppliedName).toMatch(/^fake_[0-9a-f]{8}$/);
    expect([again.SuppliedName, email.FromName]).toEqual([first.SuppliedName, first.SuppliedName]);
    const [none] = engine.anonymize(
      [{ ...cases[0], SuppliedName: 'Zoe', SuppliedEmail: null }],
      [rules[1]],
    );
    expect(none.SuppliedName).not.toBe(first.SuppliedName);
  });

  it('is given one name a record by a template of rules, as before', () => {
    const engine = new AnonymizationEngine(undefined, 'k'.repeat(64));
    const [first, again] = engine.anonymize(cases, rules);
    expect(again.SuppliedName).not.toBe(first.SuppliedName);
  });
});

describe("a person's number held as a number", () => {
  const over = (fieldApiName: string, method: DataOpsAnonymizationRule['method'], takes = {}) => ({
    objectApiName: 'Contact',
    fieldApiName,
    method,
    config: {},
    takes: { type: 'double', digits: 18, ...takes },
  });
  const ofRun = (everything: boolean) =>
    new AnonymizationEngine(undefined, 'k'.repeat(64), everything);

  it('takes from fake a made-up number, where the token of a text had the org refuse the record', () => {
    const rules = [over('Mobile__c', 'fake'), over('NIR__c', 'fake')];
    const held = { Mobile__c: 33_612_345_678, NIR__c: 185_077_512_345_678 };
    for (const everything of [true, false]) {
      const [written] = ofRun(everything).anonymize([held], rules);
      expect(isFictional(written.Mobile__c)).toBe(true);
      expect(String(written.NIR__c)).toMatch(/^[1-9]\d{14}$/);
      expect(written.NIR__c).not.toBe(held.NIR__c);
    }
  });

  it('is replaced in the texts of its record, by the number its field takes, everything asked for', () => {
    // A number no form tells from another: its field alone says whose it is.
    const held = { National_Id__c: 880_123_456, Notes__c: 'Known as 880123456 since May.' };
    const rules = [
      over('Notes__c', 'redact', { type: 'textarea' }),
      over('National_Id__c', 'fake'),
    ];
    const [written] = ofRun(true).anonymize([held], rules);
    expect(written.Notes__c).toBe(`Known as ${String(written.National_Id__c)} since May.`);
  });

  it('is emptied by a rule that says so, and a count takes what its rule writes, as before', () => {
    const [written] = ofRun(true).anonymize(
      [{ Mobile__c: 33_612_345_678, Phone_Count__c: 12 }],
      [over('Mobile__c', 'nullify'), over('Phone_Count__c', 'nullify')],
    );
    expect(written).toEqual({ Mobile__c: null, Phone_Count__c: null });
  });

  it('is made up again where the org refused the one before', () => {
    const engine = ofRun(true);
    const rule = over('NIR__c', 'fake', { unique: true });
    const drawn = [0, 1, 2].map((n) => engine.madeUpFor(rule, 185_077_512_345_678, n));
    drawn.push(engine.madeUpFor(rule, 185_077_512_345_678, 0, true));
    expect(new Set(drawn).size).toBe(4);
    for (const each of drawn) expect(String(each)).toMatch(/^[1-9]\d{14}$/);
  });
});

describe('AnonymizationEngine — the number a contact typed on the case they opened', () => {
  const fake = (objectApiName: string, fieldApiName: string): DataOpsAnonymizationRule => ({
    objectApiName,
    fieldApiName,
    method: 'fake',
    config: {},
  });
  const contact = { Id: '003000000000001AAA', Phone: '+33 1 23 45 67 81' };
  const cases = [
    { Id: '500000000000001AAA', SuppliedPhone: '01 23 45 67 81' },
    { Id: '500000000000002AAA', SuppliedPhone: '01 23 45 67 99' },
  ];
  const masked = (everything: boolean): unknown[] => {
    const engine = new AnonymizationEngine(undefined, 'key', everything);
    const [person] = engine.anonymize([contact], [fake('Contact', 'Phone')]);
    const rows = engine.anonymize(cases, [fake('Case', 'SuppliedPhone')]);
    return [person.Phone, ...rows.map((row) => row.SuppliedPhone)];
  };

  it('is the one their record was given, in a run that masks everything', () => {
    const [hers, onHerCase, onAnother] = masked(true);
    // Written as she typed it on each.
    expect(hers).toMatch(/^\+33 6 39 98 \d\d \d\d$/);
    expect(onHerCase).toBe(String(hers).replace('+33 ', '0'));
    expect(onAnother).toMatch(/^06 39 98 \d\d \d\d$/);
    expect(onAnother).not.toBe(onHerCase);
    // A template of rules writes there what it wrote.
    const [byRules, onTheCase] = masked(false);
    expect(onTheCase).not.toBe(byRules);
  });
});
