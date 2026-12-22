import { describe, it, expect, beforeEach } from 'vitest';
import { FakerFallback, generateByMethod } from './FakerFallback';
import type { FieldRule } from '@sandforge/shared';
import { resolveFakerMethod } from '@sandforge/shared';
import { GEO_DATA } from './GeoCoherentGenerator';
import { LOCALE_DATA, isReservedEmailDomain, isReservedPhone, reservedPhone } from './LocaleData';

function createFakerRule(method: string, fieldName?: string): FieldRule {
  return {
    fieldApiName: fieldName ?? 'TestField',
    ruleType: 'faker',
    config: { fakerMethod: method },
  };
}

describe('FakerFallback', () => {
  let faker: FakerFallback;

  beforeEach(() => {
    faker = new FakerFallback();
  });

  describe('generate', () => {
    it('should return empty array for zero count', () => {
      const result = faker.generate([createFakerRule('name')], 0);
      expect(result).toEqual([]);
    });

    it('should return empty array for empty field rules', () => {
      const result = faker.generate([], 5);
      expect(result).toEqual([]);
    });

    it('should generate the requested number of records', () => {
      const result = faker.generate([createFakerRule('name')], 10);
      expect(result).toHaveLength(10);
    });

    it('should populate all requested fields', () => {
      const rules = [createFakerRule('name', 'FullName'), createFakerRule('email', 'Email')];
      const result = faker.generate(rules, 3);

      for (const record of result) {
        expect(record).toHaveProperty('FullName');
        expect(record).toHaveProperty('Email');
      }
    });

    it('should generate different values for different indices', () => {
      const result = faker.generate([createFakerRule('name')], 5);
      const names = result.map((r) => r['TestField']);
      const unique = new Set(names);
      expect(unique.size).toBeGreaterThan(1);
    });

    it('should handle negative count as empty', () => {
      const result = faker.generate([createFakerRule('name')], -1);
      expect(result).toEqual([]);
    });

    it('should default to lorem for missing fakerMethod', () => {
      const rule: FieldRule = {
        fieldApiName: 'TestField',
        ruleType: 'faker',
        config: {},
      };
      const result = faker.generate([rule], 1);
      expect(result).toHaveLength(1);
      expect(typeof result[0]['TestField']).toBe('string');
    });

    it('should respect minValue and maxValue for numbers', () => {
      const rule: FieldRule = {
        fieldApiName: 'Amount',
        ruleType: 'faker',
        config: { fakerMethod: 'integer', minValue: 100, maxValue: 200 },
      };
      const result = faker.generate([rule], 20);

      for (const record of result) {
        const value = record['Amount'] as number;
        expect(value).toBeGreaterThanOrEqual(100);
        expect(value).toBeLessThanOrEqual(201);
      }
    });
  });

  describe('generateByMethod', () => {
    it('should generate a name string', () => {
      const value = generateByMethod('name', 0, { min: 0, max: 100 });
      expect(typeof value).toBe('string');
      expect(value as string).toContain(' ');
    });

    it('should generate an email address', () => {
      const value = generateByMethod('email', 0, { min: 0, max: 100 });
      expect(typeof value).toBe('string');
      expect(value as string).toContain('@');
    });

    it("gives a user a username the org takes: an email address in form, on a domain nobody's mail reaches", () => {
      // A username is an email address in form, and it took a person's name:
      // the org refused every user a seed wrote.
      const usernames = new FakerFallback('fr_FR')
        .generate([createFakerRule('username', 'Username')], 12)
        .map((record) => record['Username'] as string);

      for (const username of usernames) {
        expect(username).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{8}\d+@[a-z0-9.-]+\.[a-z]+$/);
        expect(username.length).toBeLessThanOrEqual(80);
        const domain = username.split('@')[1];
        expect(isReservedEmailDomain(domain)).toBe(true);
      }
      expect(new Set(usernames).size).toBe(usernames.length);
    });

    it('gives each user of a seed a nickname of its own, within the 40 characters the field holds', () => {
      // The locale's names come round every fifteen users: a nickname made of
      // one was refused for the sixteenth, as another user's.
      const generator = new FakerFallback('en_US');
      const nicknames = generator
        .generate([createFakerRule('nickname', 'CommunityNickname')], 40)
        .map((record) => record['CommunityNickname'] as string);
      const again = new FakerFallback('en_US')
        .generate([createFakerRule('nickname', 'CommunityNickname')], 40)
        .map((record) => record['CommunityNickname'] as string);

      expect(new Set(nicknames).size).toBe(40);
      for (const nickname of nicknames) {
        expect(nickname).toMatch(/^[a-z]+\.[0-9a-f]{8}\d+$/);
        expect(nickname.length).toBeLessThanOrEqual(40);
      }
      expect(nicknames.some((nickname) => again.includes(nickname))).toBe(false);
    });

    it('sets the usernames of one seed apart from those of every other, which the org would refuse as taken', () => {
      // A username is unique across every org: the same person and index in a
      // second seed, here or in another org, would be refused.
      const rule = [createFakerRule('username', 'Username')];
      const first = new FakerFallback().generate(rule, 3).map((record) => record['Username']);
      const second = new FakerFallback().generate(rule, 3).map((record) => record['Username']);

      expect(first.filter((username) => second.includes(username))).toEqual([]);
      expect(resolveFakerMethod('internet.userName')).toBe('username');
    });

    it('gives each record a text and a number no other holds, in a seed or in the next, on a field with room for the token', () => {
      const rules: FieldRule[] = [
        { ...createFakerRule('uniqueText', 'Code'), config: { fakerMethod: 'uniqueText' } },
        {
          ...createFakerRule('uniqueText', 'Short'),
          config: { fakerMethod: 'uniqueText', maxLength: 10 },
        },
        {
          ...createFakerRule('uniqueNumber', 'Serial'),
          config: { fakerMethod: 'uniqueNumber', maxValue: 999_999_999 },
        },
      ];
      const first = new FakerFallback().generate(rules, 2000);
      const second = new FakerFallback().generate(rules, 2000);
      for (const name of ['Code', 'Short', 'Serial']) {
        const values = new Set([...first, ...second].map((record) => record[name]));
        expect(values.size, name).toBe(4000);
      }
      expect(first.every((record) => String(record['Short']).length === 10)).toBe(true);
      expect(first[0]['Code']).toMatch(/^[0-9A-F]{8}-00001$/);
    });

    it('keeps a unique text apart in a field too short for a run to be told from another', () => {
      const rule: FieldRule = {
        ...createFakerRule('uniqueText'),
        config: { fakerMethod: 'uniqueText', maxLength: 3 },
      };
      const values = new FakerFallback().generate([rule], 1500).map((r) => r['TestField']);
      expect(new Set(values).size).toBe(1500);
      expect(values.every((value) => String(value).length === 3)).toBe(true);
    });

    it('lets the next seed repeat the values of a field of few characters or digits, never twice in one seed', () => {
      const rules: FieldRule[] = [
        {
          ...createFakerRule('uniqueText', 'Code'),
          config: { fakerMethod: 'uniqueText', maxLength: 4 },
        },
        {
          ...createFakerRule('uniqueNumber', 'Score'),
          config: { fakerMethod: 'uniqueNumber', maxValue: 9 },
        },
      ];
      const first = new FakerFallback().generate(rules, 9);
      const second = new FakerFallback().generate(rules, 9);

      // Four characters hold the record's place and nothing of the run's token.
      expect(second.map((record) => record['Code'])).toEqual(first.map((record) => record['Code']));
      // One digit holds nine values: two seeds of nine write the same ones.
      const scores = (records: typeof first) =>
        records.map((r) => Number(r['Score'])).sort((a, b) => a - b);
      expect(scores(second)).toEqual(scores(first));
      expect(new Set(first.map((record) => record['Code'])).size).toBe(9);
      expect(new Set(scores(first)).size).toBe(9);
    });

    it('counts a unique number within the digits of the field, and past them comes round', () => {
      const rule: FieldRule = {
        ...createFakerRule('uniqueNumber'),
        config: { fakerMethod: 'uniqueNumber', maxValue: 99 },
      };
      const values = new FakerFallback().generate([rule], 99).map((r) => Number(r['TestField']));
      expect(new Set(values).size).toBe(99);
      expect(Math.min(...values)).toBe(1);
      expect(Math.max(...values)).toBe(99);
    });

    it('should generate a phone number', () => {
      const value = generateByMethod('phone', 0, { min: 0, max: 100 });
      expect(typeof value).toBe('string');
      expect((value as string).length).toBeGreaterThan(0);
    });

    it('should generate a company name', () => {
      const value = generateByMethod('company', 0, { min: 0, max: 100 });
      expect(typeof value).toBe('string');
      expect((value as string).length).toBeGreaterThan(0);
    });

    it('should generate a boolean', () => {
      const value = generateByMethod('boolean', 0, { min: 0, max: 100 });
      expect(typeof value).toBe('boolean');
    });

    it('should generate a UUID', () => {
      const value = generateByMethod('uuid', 5, { min: 0, max: 100 });
      expect(typeof value).toBe('string');
      expect((value as string).split('-')).toHaveLength(5);
    });

    it('should generate a URL', () => {
      const value = generateByMethod('url', 3, { min: 0, max: 100 });
      expect(typeof value).toBe('string');
      expect(value as string).toContain('https://');
    });

    it('should generate a paragraph', () => {
      const value = generateByMethod('paragraph', 0, { min: 0, max: 100 });
      expect(typeof value).toBe('string');
      expect((value as string).split('.').length).toBeGreaterThan(2);
    });

    it('reads the faker.js spelling a persona or a template writes', () => {
      const iban = generateByMethod('finance.iban', 0, { min: 0, max: 100 }, 'fr_FR');
      expect(iban).toMatch(/^FR\d{25}$/);
      const same = (): { random: () => number } => ({ random: () => 0.37 });
      expect(generateByMethod('person.firstName', 0, { min: 0, max: 100 }, 'en_US', same())).toBe(
        generateByMethod('firstName', 0, { min: 0, max: 100 }, 'en_US', same()),
      );
    });

    it('generates every method the prebuilt templates name', () => {
      const street = generateByMethod('location.streetAddress', 3, { min: 0, max: 100 });
      expect(street).toMatch(/^\d+ \S/);
      expect(street as string).not.toContain(',');
      expect(generateByMethod('person.jobTitle', 0, { min: 0, max: 100 })).toEqual(
        expect.stringMatching(/\S+ \S+/),
      );
      expect(generateByMethod('company.catchPhrase', 1, { min: 0, max: 100 })).toEqual(
        expect.stringMatching(/\S+ \S+ \S+/),
      );
      const description = generateByMethod('commerce.productDescription', 2, { min: 0, max: 100 });
      expect(description as string).not.toMatch(/lorem|ipsum/);
      expect(generateByMethod('date.soon', 0, { min: 0, max: 100 })).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('refuses an unknown method instead of passing a sentence off as its value', () => {
      expect(() => generateByMethod('unknownMethod', 0, { min: 0, max: 100 })).toThrow(
        /"unknownMethod" is not implemented/,
      );
    });

    it('should generate a zip code', () => {
      const value = generateByMethod('zipCode', 0, { min: 0, max: 100 });
      expect(typeof value).toBe('string');
      expect((value as string).length).toBeGreaterThanOrEqual(5);
    });
  });

  describe('locale-aware generation', () => {
    it('should generate French names with fr_FR locale', () => {
      const frFaker = new FakerFallback('fr_FR');
      const rules = [createFakerRule('firstName', 'FirstName')];
      const result = frFaker.generate(rules, 5);
      const frNames = LOCALE_DATA.fr_FR.firstNames;
      for (const record of result) {
        expect(frNames).toContain(record['FirstName']);
      }
    });

    it('should generate German names with de_DE locale', () => {
      const deFaker = new FakerFallback('de_DE');
      const rules = [createFakerRule('firstName', 'FirstName')];
      const result = deFaker.generate(rules, 5);
      const deNames = LOCALE_DATA.de_DE.firstNames;
      for (const record of result) {
        expect(deNames).toContain(record['FirstName']);
      }
    });

    it('should generate Japanese names with ja_JP locale', () => {
      const jaFaker = new FakerFallback('ja_JP');
      const rules = [createFakerRule('firstName', 'FirstName')];
      const result = jaFaker.generate(rules, 5);
      const jaNames = LOCALE_DATA.ja_JP.firstNames;
      for (const record of result) {
        expect(jaNames).toContain(record['FirstName']);
      }
    });

    it('should generate geo-coherent city and country', () => {
      const frFaker = new FakerFallback('fr_FR');
      const rules = [createFakerRule('city', 'City'), createFakerRule('country', 'Country')];
      const result = frFaker.generate(rules, 5);
      for (const record of result) {
        expect(record['Country']).toBe('France');
        const frCities = GEO_DATA.fr_FR.map((t) => t.city);
        expect(frCities).toContain(record['City']);
      }
    });

    it('should generate locale-appropriate email domain', () => {
      const frFaker = new FakerFallback('fr_FR');
      const rules = [createFakerRule('email', 'Email')];
      const result = frFaker.generate(rules, 3);
      for (const record of result) {
        const email = record['Email'] as string;
        const domain = email.split('@')[1];
        expect(LOCALE_DATA.fr_FR.emailDomains).toContain(domain);
      }
    });

    it('should generate locale phone format', () => {
      const frFaker = new FakerFallback('fr_FR');
      const rules = [createFakerRule('phone', 'Phone')];
      const result = frFaker.generate(rules, 1);
      const phone = result[0]['Phone'] as string;
      expect(phone).toMatch(/^\+33/);
    });

    it('draws a number of its own for each phone field of a record, every one fictional', () => {
      // Drawn from the record's index alone, a contact's Phone and
      // MobilePhone were the same number.
      const rules = [
        createFakerRule('phone', 'Phone'),
        createFakerRule('lastName', 'LastName'),
        createFakerRule('phone', 'MobilePhone'),
      ];
      const result = new FakerFallback('fr_FR').generate(rules, 50);
      const numbers = result.flatMap((record) => [record['Phone'], record['MobilePhone']]);

      for (const record of result) expect(record['MobilePhone']).not.toBe(record['Phone']);
      expect(new Set(numbers).size).toBe(numbers.length);
      for (const number of numbers) expect(isReservedPhone(String(number), 'fr_FR')).toBe(true);
    });

    it('draws the same numbers again for the same template, and one phone field as before', () => {
      const rules = [createFakerRule('phone', 'Phone'), createFakerRule('phone', 'MobilePhone')];

      expect(new FakerFallback('fr_FR').generate(rules, 5)).toEqual(
        new FakerFallback('fr_FR').generate(rules, 5),
      );
      expect(
        new FakerFallback('fr_FR')
          .generate([createFakerRule('phone', 'Phone')], 3)
          .map((record) => record['Phone']),
      ).toEqual([0, 1, 2].map((index) => reservedPhone('fr_FR', index)));
    });

    it('draws the phone numbers of a slice from its place among the records, as one generation of all would', () => {
      // A seed generates an object a slice at a time: the second slice drew
      // the numbers of the first again.
      const rules = [createFakerRule('phone', 'Phone'), createFakerRule('phone', 'MobilePhone')];
      const whole = new FakerFallback('fr_FR').generate(rules, 10);

      const slice = new FakerFallback('fr_FR').generate(rules, 4, 6);

      expect(slice).toEqual(whole.slice(6));
    });

    it('should support per-rule fakerLocale override', () => {
      const enFaker = new FakerFallback('en_US');
      const rule: FieldRule = {
        fieldApiName: 'FirstName',
        ruleType: 'faker',
        config: { fakerMethod: 'firstName', fakerLocale: 'fr_FR' },
      };
      const result = enFaker.generate([rule], 5);
      const frNames = LOCALE_DATA.fr_FR.firstNames;
      for (const record of result) {
        expect(frNames).toContain(record['FirstName']);
      }
    });

    it('should restore locale after per-rule override', () => {
      const enFaker = new FakerFallback('en_US');
      const rules: FieldRule[] = [
        {
          fieldApiName: 'FrenchName',
          ruleType: 'faker',
          config: { fakerMethod: 'firstName', fakerLocale: 'fr_FR' },
        },
        {
          fieldApiName: 'EnglishName',
          ruleType: 'faker',
          config: { fakerMethod: 'firstName' },
        },
      ];
      const result = enFaker.generate(rules, 3);
      const enNames = LOCALE_DATA.en_US.firstNames;
      for (const record of result) {
        expect(enNames).toContain(record['EnglishName']);
      }
    });

    it('should support setLocale to change locale', () => {
      const faker = new FakerFallback('en_US');
      faker.setLocale('de_DE');
      const rules = [createFakerRule('firstName', 'FirstName')];
      const result = faker.generate(rules, 3);
      const deNames = LOCALE_DATA.de_DE.firstNames;
      for (const record of result) {
        expect(deNames).toContain(record['FirstName']);
      }
    });

    it('should generate state from geo-coherent tuples', () => {
      const frFaker = new FakerFallback('fr_FR');
      const rules = [createFakerRule('state', 'State')];
      const result = frFaker.generate(rules, 3);
      const frStates = GEO_DATA.fr_FR.map((t) => t.state);
      for (const record of result) {
        expect(frStates).toContain(record['State']);
      }
    });
  });

  describe('draws', () => {
    /** The same sequence for the same seed (mulberry32), as the command line draws. */
    function seeded(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const TODAY = new Date('2026-10-20T10:00:00.000Z');
    const today = (): Date => TODAY;
    const person = [
      createFakerRule('person.firstName', 'FirstName'),
      createFakerRule('person.lastName', 'LastName'),
      createFakerRule('internet.email', 'Email'),
    ];

    it('draws a first and a last name apart, from pools of two hundred each', () => {
      // The thousand contacts of a template were fifteen people: the first and
      // the last name came from the same index of two lists of fifteen.
      const records = new FakerFallback('en_US', { random: seeded(1) }).generate(person, 1000);
      const people = new Set(
        records.map((r) => `${String(r['FirstName'])} ${String(r['LastName'])}`),
      );
      expect(people.size).toBeGreaterThan(900);
      expect(new Set(records.map((r) => r['FirstName'])).size).toBeGreaterThan(150);
      for (const locale of Object.keys(LOCALE_DATA) as Array<keyof typeof LOCALE_DATA>) {
        expect(LOCALE_DATA[locale].firstNames.length).toBeGreaterThanOrEqual(200);
        expect(LOCALE_DATA[locale].lastNames.length).toBeGreaterThanOrEqual(200);
      }
    });

    it('writes another set on another run, and the same one for the same seed', () => {
      const one = new FakerFallback('en_US').generate(person, 50);
      const two = new FakerFallback('en_US').generate(person, 50);
      expect(one.map((r) => r['LastName'])).not.toEqual(two.map((r) => r['LastName']));
      const strip = (records: Array<Record<string, unknown>>): unknown[] =>
        records.map((r) => [r['FirstName'], r['LastName']]);
      expect(strip(new FakerFallback('fr_FR', { random: seeded(9) }).generate(person, 20))).toEqual(
        strip(new FakerFallback('fr_FR', { random: seeded(9) }).generate(person, 20)),
      );
    });

    it('gives a record an email address on its own name, its accents taken off', () => {
      const records = new FakerFallback('fr_FR', { random: seeded(3) }).generate(person, 200);
      for (const [index, r] of records.entries()) {
        const plain = (name: unknown): string =>
          String(name)
            .normalize('NFD')
            .replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .replace(/[^a-z]/g, '');
        expect(String(r['Email'])).toBe(
          `${plain(r['FirstName'])}.${plain(r['LastName'])}${index}@${String(r['Email']).split('@')[1]}`,
        );
        expect(String(r['Email'])).toMatch(/^[a-z]+\.[a-z]+\d+@/);
      }
    });

    it('gives no two accounts of a run the same company until the locale runs out of them', () => {
      // Five hundred accounts carried ten names, "Acme Corp" fifty times.
      const faker = new FakerFallback('de_DE', { random: seeded(4) });
      const names = faker.generate([createFakerRule('company.name', 'Name')], 300);
      expect(new Set(names.map((r) => r['Name'])).size).toBe(300);
      expect(LOCALE_DATA.de_DE.companies.length).toBeGreaterThanOrEqual(300);
    });

    it('gives five hundred accounts five hundred names, past the locale’s companies too', () => {
      // 500 accounts got 360 names: the list came round, and 140 accounts
      // shared a name with another of the run.
      const faker = new FakerFallback('en_US', { random: seeded(11) });
      const names = faker
        .generate([createFakerRule('company.name', 'Name')], 500)
        .map((r) => String(r['Name']));

      expect(LOCALE_DATA.en_US.companies.length).toBe(360);
      expect(new Set(names).size).toBe(500);
      // The first 360 are the locale's own; the rest are their branches,
      // a region of the country beside the root, with no number.
      const own = new Set(LOCALE_DATA.en_US.companies);
      expect(names.slice(0, 360).every((name) => own.has(name))).toBe(true);
      for (const name of names.slice(360)) {
        expect(own.has(name)).toBe(false);
        expect(name).toMatch(/^\p{Lu}\p{Ll}+ Pacific \p{Lu}\p{Ll}+$/u);
      }
    });

    it('keeps the names of a run unique once every region is used, numbering the branches', () => {
      const faker = new FakerFallback('fr_FR', { random: seeded(12) });
      const count = LOCALE_DATA.fr_FR.companies.length * 8;
      const names = faker
        .generate([createFakerRule('company.name', 'Name')], count)
        .map((r) => String(r['Name']));

      expect(new Set(names).size).toBe(count);
      expect(names.at(-1)).toMatch(/ 2$/);
    });

    it("draws a record's city, state, country and postal code from one address", () => {
      const rules = ['city', 'state', 'country', 'zipCode'].map((m) => createFakerRule(m, m));
      const records = new FakerFallback('es_ES', { random: seeded(5) }).generate(rules, 100);
      const tuples = GEO_DATA.es_ES;
      for (const r of records) {
        expect(tuples).toContainEqual({
          city: r['city'],
          state: r['state'],
          country: r['country'],
          zipCode: r['zipCode'],
        });
      }
      expect(new Set(records.map((r) => r['city'])).size).toBeGreaterThan(5);
    });

    it("writes a street the way the locale's addresses do", () => {
      const street = (locale: string): string =>
        String(
          new FakerFallback(locale, { random: seeded(6) }).generate(
            [createFakerRule('location.streetAddress', 'Street')],
            1,
          )[0]['Street'],
        );
      expect(street('en_US')).toMatch(/^\d+ [A-Z]/);
      expect(street('fr_FR')).toMatch(/^\d+ (rue|avenue|boulevard|place|chemin|allée) /);
      expect(street('de_DE')).toMatch(/\D \d+$/);
      expect(street('pt_BR')).toMatch(/, \d+$/);
    });

    it('dates a close in the weeks to come, a past date in the past year and a birth 20 to 65 years back', () => {
      // Dates ran from fixed days: every close date of a run fell before
      // 2026-07-20, and every contact was born after 2021.
      const rules = [
        createFakerRule('date.soon', 'CloseDate'),
        createFakerRule('date.past', 'Signed'),
        createFakerRule('date.birthdate', 'Birthdate'),
        createFakerRule('futureDateTime', 'StartDateTime'),
        createFakerRule('pastDateTime', 'ClosedAt'),
      ];
      const records = new FakerFallback('en_US', { random: seeded(7), today }).generate(rules, 300);
      const day = (value: unknown): number => new Date(String(value)).getTime();
      const DAY = 86_400_000;
      for (const r of records) {
        expect(day(r['CloseDate'])).toBeGreaterThan(TODAY.getTime() - DAY);
        expect(day(r['CloseDate'])).toBeLessThanOrEqual(TODAY.getTime() + 121 * DAY);
        expect(day(r['Signed'])).toBeLessThan(TODAY.getTime());
        expect(day(r['Signed'])).toBeGreaterThan(TODAY.getTime() - 367 * DAY);
        const age = (TODAY.getTime() - day(r['Birthdate'])) / (365.25 * DAY);
        expect(age).toBeGreaterThanOrEqual(19.9);
        expect(age).toBeLessThanOrEqual(65.1);
        const start = new Date(String(r['StartDateTime']));
        expect(String(r['StartDateTime'])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:(00|30):00\.000Z$/);
        expect(start.getTime()).toBeGreaterThan(TODAY.getTime());
        expect(start.getUTCHours()).toBeGreaterThanOrEqual(8);
        expect(start.getUTCHours()).toBeLessThanOrEqual(16);
        expect(String(r['ClosedAt'])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:(00|30):00\.000Z$/);
        expect(day(r['ClosedAt'])).toBeLessThan(TODAY.getTime());
        expect(day(r['ClosedAt'])).toBeGreaterThan(TODAY.getTime() - 367 * DAY);
      }
    });

    it('gives a case a subject a customer would write, and its comments what an agent writes', () => {
      const records = new FakerFallback('en_US', { random: seeded(8) }).generate(
        [createFakerRule('caseSubject', 'Subject'), createFakerRule('caseComment', 'CommentBody')],
        200,
      );
      expect(new Set(records.map((r) => r['Subject'])).size).toBeGreaterThan(15);
      for (const r of records) {
        expect(String(r['Subject'])).not.toMatch(/lorem|ipsum/);
        expect(String(r['CommentBody'])).not.toMatch(/lorem|ipsum/);
      }
    });

    it('draws a UUID of its own for each record, which an article URL name needs', () => {
      const records = new FakerFallback('en_US').generate(
        [createFakerRule('string.uuid', 'U')],
        100,
      );
      const ids = records.map((r) => String(r['U']));
      expect(new Set(ids).size).toBe(100);
      for (const id of ids) {
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      }
    });

    it('names in a product description the product its name gives', () => {
      const records = new FakerFallback('en_US', { random: seeded(10) }).generate(
        [
          createFakerRule('commerce.productName', 'Name'),
          createFakerRule('commerce.productDescription', 'Description'),
        ],
        30,
      );
      for (const r of records) expect(String(r['Description'])).toContain(String(r['Name']));
    });
  });
});
