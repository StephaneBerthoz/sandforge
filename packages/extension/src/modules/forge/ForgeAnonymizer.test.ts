import { describe, it, expect } from 'vitest';
import {
  ForgeAnonymizer,
  fieldsAnonymizedOn,
  runAnonymization,
  shortTextsLine,
} from './ForgeAnonymizer.js';
import type { PIIFieldInfo } from './ForgeAnonymizer.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import {
  COMPUTED_NUMBERS,
  IDENTITY_NUMBERS,
  isFictional,
  LOOK_ALIKES,
  numberField,
  PERSONAL_NUMBERS,
  PHONE_NUMBERS,
  rowOf,
  type NumberField,
} from '../../test/numberFields.js';
import type {
  AnonymizationMethod,
  ForgeAnonymizationCategory,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';

describe('ForgeAnonymizer', () => {
  const anonymizer = new ForgeAnonymizer();

  describe('categorizeField', () => {
    it('should categorize email type fields', () => {
      expect(anonymizer.categorizeField('Email', 'email')).toBe('email');
    });

    it('should categorize email by field name', () => {
      expect(anonymizer.categorizeField('PersonEmail', 'string')).toBe('email');
    });

    it('should categorize phone type fields', () => {
      expect(anonymizer.categorizeField('Phone', 'phone')).toBe('phone');
    });

    it('should categorize phone by field name patterns', () => {
      expect(anonymizer.categorizeField('MobilePhone', 'string')).toBe('phone');
      expect(anonymizer.categorizeField('Fax', 'string')).toBe('phone');
    });

    it('puts a text its API name gives to a phone number or an address in that category', () => {
      expect(anonymizer.categorizeField('SMS_Number__c', 'string')).toBe('phone');
      expect(anonymizer.categorizeField('Tel_Portable__c', 'string')).toBe('phone');
      expect(anonymizer.categorizeField('Courriel__c', 'string')).toBe('email');
    });

    it('should categorize name fields', () => {
      expect(anonymizer.categorizeField('FirstName', 'string')).toBe('name');
      expect(anonymizer.categorizeField('LastName', 'string')).toBe('name');
      expect(anonymizer.categorizeField('Name', 'string')).toBe('name');
    });

    it('puts every field the detector calls a name in the name category', () => {
      expect(anonymizer.categorizeField('MiddleName', 'string')).toBe('name');
      expect(anonymizer.categorizeField('Last_Name__c', 'string')).toBe('name');
      expect(anonymizer.categorizeField('SuppliedName', 'string')).toBe('name');
    });

    it("puts a person's name beside a contact point's in the name category, and no number nor choice there", () => {
      for (const name of ['Phone_First_Name__c', 'Email_Last_Name__c', 'Mobile_Surname__c']) {
        expect(anonymizer.categorizeField(name, 'string'), name).toBe('name');
      }
      // The type says it first.
      expect(anonymizer.categorizeField('Phone_First_Name__c', 'phone')).toBe('phone');
      expect(anonymizer.categorizeField('Email_Last_Name__c', 'email')).toBe('email');
      // No one's name: the contact point it says.
      expect(anonymizer.categorizeField('Home_Phone__c', 'string')).toBe('phone');
      expect(anonymizer.categorizeField('Phone_Name_Tag__c', 'string')).toBe('phone');
      expect(anonymizer.categorizeField('Phone_Name_Tag__c', 'phone')).toBe('phone');
      expect(anonymizer.categorizeField('Email_Name__c', 'string')).toBe('email');
    });

    it('reads a contact point, a name and a national number in the languages the product speaks, Italian and Dutch', () => {
      const read = {
        phone: 'Telefono__c Telefon__c Celular__c Movil__c Telefone__c Handynummer__c Cellulare__c',
        email: 'Correo__c Correo_Electronico__c Posta_Elettronica__c Emailadres__c',
        name: 'Apellido_Paterno__c Vorname__c Nachname__c Sobrenome__c Cognome__c Roepnaam__c',
        ssn_id: 'DNI__c NIE__c CPF__c Steuernummer__c Codice_Fiscale__c BSN__c',
      };
      for (const [category, names] of Object.entries(read)) {
        for (const name of names.split(' ')) {
          expect(anonymizer.categorizeField(name, 'string'), name).toBe(category);
        }
      }
      // An adjective, a make, a unit of postage and a count.
      for (const name of ['Handy_Tip__c', 'Marca_Movil__c', 'Correo_Postal__c', 'Codice__c']) {
        expect(['phone', 'email', 'name', 'ssn_id'], name).not.toContain(
          anonymizer.categorizeField(name, 'string'),
        );
      }
    });

    it('writes made-up values over them in the mode standard, and a name read beside its other half', () => {
      const held = {
        Telefono__c: '+34 612 345 678',
        Correo__c: 'ottoline.vasquez@acme.example',
        Nombre__c: 'Ottoline',
        Apellido__c: 'Vasquez',
        DNI__c: '12345678Z',
      };
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Solicitud__c',
        records: [held],
        sourceIds: ['a00000000000001AAA'],
        fields: Object.keys(held).map((name) => ({ name, type: 'string', length: 60 })),
        methods: {},
      });
      for (const [name, value] of Object.entries(held)) {
        expect(JSON.stringify(row), name).not.toContain(value);
      }
      expect(String(row.Telefono__c)).toMatch(/^[+\d ().-]+$/);
      expect(String(row.Correo__c)).toMatch(/\.invalid$/);
      expect(String(row.Nombre__c)).toMatch(/^fake_[0-9a-f]{8}$/);
    });

    it('copies a text that says the type, the country or the scheme of a paper, and replaces its number', () => {
      const detector = new PIIDetector();
      const said =
        'Tipo_Documento_Identidad__c Tipo_Documento_De_Identidad__c Pais_Pasaporte__c ' +
        'Pays_Passeport__c Lugar_Expedicion_Pasaporte__c Categorie_Permis_Conduire__c ' +
        'Tipo_Licencia_Conducir__c Regimen_Seguridad_Social__c Statut_Passeport__c';
      const numbers = ['Numero_Pasaporte__c', 'Documento_De_Identidad__c'];
      const fields = [...said.split(' '), ...numbers].map((name) => ({ name, type: 'string' }));
      const held = Object.fromEntries(fields.map(({ name }) => [name, 'Espagne']));
      const personal = new Set(personalFieldsByApiName(detector, fields));
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Solicitud__c',
        records: [held],
        sourceIds: ['a00000000000001AAA'],
        fields: fields.filter(({ name }) => personal.has(name)),
        methods: {},
      });
      const replaced = Object.keys(held).filter((name) => row[name] !== held[name]);
      expect(replaced).toEqual(numbers);
    });

    it('writes a made-up name over the one such a field holds, in the mode standard too', () => {
      const held = { Phone_First_Name__c: 'Ottoline', Home_Phone__c: 'ask reception' };
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [held],
        sourceIds: ['003000000000001AAA'],
        fields: Object.keys(held).map((name) => ({ name, type: 'string', length: 40 })),
        methods: {},
      });
      expect(String(row.Phone_First_Name__c)).toMatch(/^fake_[0-9a-f]{8}$/);
      // No digit, no number: it stays, as before.
      expect(row.Home_Phone__c).toBe('ask reception');
    });

    it('should categorize address fields', () => {
      expect(anonymizer.categorizeField('MailingStreet', 'string')).toBe('address');
      expect(anonymizer.categorizeField('BillingCity', 'string')).toBe('address');
      expect(anonymizer.categorizeField('ShippingPostalCode', 'string')).toBe('address');
      expect(anonymizer.categorizeField('Country', 'string')).toBe('address');
      expect(anonymizer.categorizeField('MailingState', 'string')).toBe('address');
      expect(anonymizer.categorizeField('BillingAddress', 'string')).toBe('address');
      expect(anonymizer.categorizeField('ZipCode__c', 'string')).toBe('address');
    });

    it('should categorize SSN/ID fields', () => {
      expect(anonymizer.categorizeField('SSN__c', 'string')).toBe('ssn_id');
      expect(anonymizer.categorizeField('National_Id__c', 'string')).toBe('ssn_id');
      expect(anonymizer.categorizeField('Passport_Number__c', 'string')).toBe('ssn_id');
      expect(anonymizer.categorizeField('DriverLicense__c', 'string')).toBe('ssn_id');
      expect(anonymizer.categorizeField('Driving_Licence__c', 'string')).toBe('ssn_id');
    });

    it('should categorize financial fields', () => {
      expect(anonymizer.categorizeField('CreditCardNumber__c', 'string')).toBe('financial');
      expect(anonymizer.categorizeField('CVV__c', 'string')).toBe('financial');
      expect(anonymizer.categorizeField('IBAN__c', 'string')).toBe('financial');
      expect(anonymizer.categorizeField('RoutingNumber__c', 'string')).toBe('financial');
      expect(anonymizer.categorizeField('BankAccount__c', 'string')).toBe('financial');
    });

    it('should categorize unknown fields as other', () => {
      expect(anonymizer.categorizeField('Amount', 'currency')).toBe('other');
      expect(anonymizer.categorizeField('Description', 'textarea')).toBe('other');
      expect(anonymizer.categorizeField('Custom__c', 'string')).toBe('other');
    });
  });

  describe('getDefaultMethod', () => {
    it('should return fake for email', () => {
      expect(anonymizer.getDefaultMethod('email')).toBe('fake');
    });

    it('should return mask for phone', () => {
      expect(anonymizer.getDefaultMethod('phone')).toBe('mask');
    });

    it('should return fake for name', () => {
      expect(anonymizer.getDefaultMethod('name')).toBe('fake');
    });

    it('should return fake for address', () => {
      expect(anonymizer.getDefaultMethod('address')).toBe('fake');
    });

    it('should return redact for ssn_id', () => {
      expect(anonymizer.getDefaultMethod('ssn_id')).toBe('redact');
    });

    it('should return hash for financial', () => {
      expect(anonymizer.getDefaultMethod('financial')).toBe('hash');
    });

    it('should return nullify for other', () => {
      expect(anonymizer.getDefaultMethod('other')).toBe('nullify');
    });
  });

  describe('getDefaults', () => {
    it('should return a complete map of all categories', () => {
      const defaults = anonymizer.getDefaults();
      const categories: ForgeAnonymizationCategory[] = [
        'email',
        'phone',
        'name',
        'address',
        'ssn_id',
        'financial',
        'other',
      ];
      for (const cat of categories) {
        expect(defaults[cat]).toBeDefined();
      }
    });

    it('should match individual getDefaultMethod results', () => {
      const defaults = anonymizer.getDefaults();
      const categories: ForgeAnonymizationCategory[] = [
        'email',
        'phone',
        'name',
        'address',
        'ssn_id',
        'financial',
        'other',
      ];
      for (const cat of categories) {
        expect(defaults[cat]).toBe(anonymizer.getDefaultMethod(cat));
      }
    });
  });

  describe('anonymizeRecords', () => {
    it('should anonymize PII fields while keeping non-PII unchanged', () => {
      const records = [{ Id: '001A', Email: 'john@test.com', Name: 'Acme Corp', Amount: 500 }];
      const piiFields: PIIFieldInfo[] = [{ name: 'Email', type: 'email' }];
      const categoryRules = anonymizer.getDefaults();

      const result = anonymizer.anonymizeRecords(records, piiFields, categoryRules, 'Account');

      // Email should be anonymized (fake method)
      expect(result[0]['Email']).not.toBe('john@test.com');
      // Non-PII fields should be unchanged
      expect(result[0]['Name']).toBe('Acme Corp');
      expect(result[0]['Amount']).toBe(500);
    });

    it('should not mutate original records', () => {
      const records = [{ Id: '001B', Email: 'jane@test.com' }];
      const piiFields: PIIFieldInfo[] = [{ name: 'Email', type: 'email' }];
      const categoryRules = anonymizer.getDefaults();

      anonymizer.anonymizeRecords(records, piiFields, categoryRules, 'Contact');

      expect(records[0]['Email']).toBe('jane@test.com');
    });

    it('should apply different methods based on category', () => {
      const records = [
        { Id: '001C', Email: 'test@example.com', SSN__c: '123-45-6789', Notes: 'Some text' },
      ];
      const piiFields: PIIFieldInfo[] = [
        { name: 'Email', type: 'email' },
        { name: 'SSN__c', type: 'string' },
        { name: 'Notes', type: 'string' },
      ];
      const categoryRules = anonymizer.getDefaults();

      const result = anonymizer.anonymizeRecords(records, piiFields, categoryRules, 'Contact');

      // Email -> fake (should be different from original)
      expect(result[0]['Email']).not.toBe('test@example.com');
      // SSN -> redact
      expect(result[0]['SSN__c']).toBe('[REDACTED]');
      // Notes -> other -> nullify
      expect(result[0]['Notes']).toBeNull();
    });

    it('should handle empty records array', () => {
      const piiFields: PIIFieldInfo[] = [{ name: 'Email', type: 'email' }];
      const categoryRules = anonymizer.getDefaults();

      const result = anonymizer.anonymizeRecords([], piiFields, categoryRules, 'Account');
      expect(result).toEqual([]);
    });

    it('should handle empty piiFields array', () => {
      const records = [{ Id: '001D', Name: 'Test' }];
      const categoryRules = anonymizer.getDefaults();

      const result = anonymizer.anonymizeRecords(records, [], categoryRules, 'Account');
      expect(result[0]['Name']).toBe('Test');
    });

    it('should handle multiple records', () => {
      const records = [
        { Id: '001E', Phone: '555-1234' },
        { Id: '001F', Phone: '555-5678' },
      ];
      const piiFields: PIIFieldInfo[] = [{ name: 'Phone', type: 'phone' }];
      const categoryRules = anonymizer.getDefaults();

      const result = anonymizer.anonymizeRecords(records, piiFields, categoryRules, 'Contact');

      // Phone -> mask (last 4 visible)
      expect(result[0]['Phone']).not.toBe('555-1234');
      expect(result[1]['Phone']).not.toBe('555-5678');
      expect(result).toHaveLength(2);
    });
  });

  it('unticks a checkbox a personal attribute names, whatever the method of its category', () => {
    for (const other of ['nullify', 'fake', 'hash'] as const) {
      const [row] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Id: '003000000000001AAA', Disability__c: true }],
        sourceIds: ['003000000000001AAA'],
        fields: [{ name: 'Disability__c', type: 'boolean' }],
        methods: { other },
      });

      expect(row, other).toEqual({ Id: '003000000000001AAA', Disability__c: false });
    }
  });

  describe('anonymize', () => {
    it('anonymizes each field with the method of its category, the default where none is given', () => {
      // Under a key of its own: the four digits drawn are one time in ten thousand those it had.
      const [row] = new ForgeAnonymizer(undefined, 'run key').anonymize({
        objectApiName: 'Contact',
        records: [{ Email: 'one@source.com', Phone: '0102030405', LastName: 'Source' }],
        sourceIds: ['003000000000001'],
        fields: [
          { name: 'Email', type: 'email' },
          { name: 'Phone', type: 'phone' },
        ],
        methods: { email: 'redact' },
      });

      // Redacted, and still an address the email field takes, delivered nowhere.
      expect(row['Email']).toBe('REDACTED@example.invalid');
      // No method given for phones: their default, a mask, which kept the last
      // four digits of the real number; a fictional one instead, in the
      // layout of the number it replaces.
      expect(String(row['Phone'])).toMatch(/^063998\d{4}$/);
      expect(String(row['Phone'])).not.toContain('0405');
      expect(row['LastName']).toBe('Source');
    });

    it('fits what a method writes to its field: cut to the length of a text, empty in a number or a date', () => {
      const [row] = anonymizer.anonymize({
        objectApiName: 'Payment__c',
        records: [
          {
            Card_Code__c: '123',
            Card_Number__c: '4111 1111 1111 1111',
            Card_Expiry__c: '2027-12-01',
            Card_Limit__c: 5000,
          },
        ],
        sourceIds: ['a01xx000001'],
        fields: [
          { name: 'Card_Code__c', type: 'string', length: 4 },
          { name: 'Card_Number__c', type: 'string', length: 20 },
          { name: 'Card_Expiry__c', type: 'date' },
          { name: 'Card_Limit__c', type: 'double' },
        ],
        methods: {},
      });

      expect(row.Card_Code__c).toMatch(/^[0-9a-f]{4}$/);
      expect(row.Card_Number__c).toMatch(/^[0-9a-f]{20}$/);
      expect(row.Card_Expiry__c).toBeNull();
      expect(row.Card_Limit__c).toBeNull();
    });

    it('writes a persona’s address under example.invalid, and keeps another domain under .invalid', () => {
      const [persona] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Email: 'one@source.com' }],
        sourceIds: ['003000000000001'],
        fields: [{ name: 'Email', type: 'email' }],
        methods: { email: 'fake' },
      });
      const [generalized] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Email: 'one@source.com' }],
        sourceIds: ['003000000000001'],
        fields: [{ name: 'Email', type: 'email' }],
        methods: { email: 'generalize' },
      });

      expect(String(persona['Email'])).toMatch(/^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/);
      expect(generalized['Email']).toBe('***@source.com.invalid');
    });

    describe('the addresses of a list', () => {
      const write = (
        by: ForgeAnonymizer,
        objectApiName: string,
        record: Record<string, unknown>,
        fields: PIIFieldInfo[],
        over: Partial<Parameters<ForgeAnonymizer['anonymize']>[0]> = {},
      ): Record<string, unknown> =>
        by.anonymize({
          objectApiName,
          records: [record],
          sourceIds: ['02s000000000001'],
          fields,
          methods: {},
          ...over,
        })[0];
      const RECIPIENTS: PIIFieldInfo = { name: 'ToAddress', type: 'textarea', length: 4000 };

      it('gives each recipient the address their record was given, theirs made unreachable before or not', () => {
        const by = new ForgeAnonymizer();
        const jane = write(by, 'Contact', { Email: 'jane@acme.com.invalid' }, [
          { name: 'Email', type: 'email', length: 80 },
        ]);

        const email = write(
          by,
          'EmailMessage',
          { ToAddress: 'Jane <jane@acme.com.invalid>; bob@acme.com.invalid' },
          [RECIPIENTS],
        );

        const [first, second, ...rest] = String(email['ToAddress']).split('; ');
        expect(first).toBe(jane['Email']);
        expect(second).toMatch(/^fake_[0-9a-f]{8}@example\.invalid$/);
        expect(rest).toEqual([]);
        // Whoever opened a case by web, and one relation of the email.
        const met = { SuppliedEmail: 'JANE@acme.com', RelationAddress: 'jane@acme.com' };
        expect(
          write(by, 'Case', met, [
            { name: 'SuppliedEmail', type: 'email' },
            { name: 'RelationAddress', type: 'string' },
          ]),
        ).toEqual({ SuppliedEmail: first, RelationAddress: first });
      });

      it('reads the source of a list a stage before gave short addresses to', () => {
        const by = new ForgeAnonymizer();
        const jane = write(by, 'Contact', { Email: 'jane@acme.com.invalid' }, [
          { name: 'Email', type: 'email' },
        ]);
        const email = write(
          by,
          'EmailMessage',
          { ToAddress: 'user-0a1b2c3d@example.invalid' },
          [RECIPIENTS],
          { asRead: () => ['jane@acme.com'] },
        );
        expect(email['ToAddress']).toBe(jane['Email']);
      });

      it('holds 100 recipients to the 4,000 characters of their field', () => {
        const by = new ForgeAnonymizer();
        const people = Array.from({ length: 100 }, (_, i) => `someone${i}@acme.com`);
        by.anonymize({
          objectApiName: 'Contact',
          records: people.map((Email) => ({ Email })),
          sourceIds: people.map((_, i) => `003${i}`),
          fields: [{ name: 'Email', type: 'email' }],
          methods: {},
        });
        const written = String(
          write(by, 'EmailMessage', { ToAddress: people.join('; ') }, [RECIPIENTS])['ToAddress'],
        );
        expect(written.length).toBeLessThanOrEqual(4000);
        expect(new Set(written.split('; ')).size).toBe(100);
        expect(written).toMatch(/^(?:[^\s@;]+@example\.invalid(?:; |$)){100}$/);
      });

      it('writes one number for each a text named for a phone holds', () => {
        const by = new ForgeAnonymizer();
        const row = write(by, 'Contact', { Phones__c: '06 12 34 56 78 / 07 11 22 33 44' }, [
          { name: 'Phones__c', type: 'string', length: 255 },
        ]);
        expect(row['Phones__c']).toMatch(/^06 39 98 \d\d \d\d; 06 39 98 \d\d \d\d$/);
      });

      describe('a phone field that holds words', () => {
        const PHONE: PIIFieldInfo = { name: 'Phone', type: 'phone', length: 40 };
        const AS_TEXT: PIIFieldInfo = { name: 'Tel__c', type: 'string', length: 40 };
        const over = { everything: true } as const;
        const FICTION = /^(?:\+33|0)63998\d{4}$/;
        /** What a run in the mode everything writes over `held`, in a phone field and in a text named for one. */
        const both = (by: ForgeAnonymizer, held: string): unknown[] =>
          [PHONE, AS_TEXT].map(
            (field) => write(by, 'Contact', { [field.name]: held }, [field], over)[field.name],
          );

        it('copies none of them in the mode everything: a number kept for fiction goes in their place', () => {
          const by = new ForgeAnonymizer(undefined, 'run-key');
          const [row] = by.anonymize({
            objectApiName: 'Contact',
            records: [
              { LastName: 'Quorvath', AssistantPhone: 'voir Mme Brulgant', Fax: 'Quorvath' },
            ],
            sourceIds: ['003000000000001'],
            fields: [
              { name: 'LastName', type: 'string', length: 80 },
              { name: 'AssistantPhone', type: 'phone', length: 40 },
              { name: 'Fax', type: 'phone', length: 40 },
            ],
            methods: {},
            everything: true,
          });
          expect(row.AssistantPhone).toMatch(FICTION);
          expect(row.Fax).toMatch(FICTION);
          expect(row.Fax).not.toBe(row.AssistantPhone);
          for (const written of both(by, 'Mme Brulgant')) expect(written).toMatch(FICTION);
          // The same words, the same number, wherever the run meets them.
          expect(new Set(both(by, 'voir Mme Brulgant'))).toEqual(new Set([row.AssistantPhone]));
          // One that names nobody goes the same way: one rule, as a masking and a Sync have.
          for (const written of both(by, 'N/A')) expect(written).toMatch(FICTION);
        });

        it('takes the whole of a number with words beside it, one made fictional before among them', () => {
          for (const held of [
            '0612345678 (Brulgant)',
            '+33 6 12 34 56 78 Mme Brulgant',
            '0639981234 (Brulgant)',
            '+33 6 39 98 12 34 Brulgant',
            'Brulgant, poste 12',
          ]) {
            for (const written of both(new ForgeAnonymizer(undefined, 'run-key'), held)) {
              expect(String(written).replace(/ /g, ''), held).toMatch(FICTION);
            }
          }
          // The number the stage before wrote stays the one it wrote.
          expect(both(new ForgeAnonymizer(), '0639981234 (Brulgant)')).toEqual([
            '0639981234',
            '0639981234',
          ]);
        });

        it('leaves an empty one empty, and a number kept for fiction as it is', () => {
          const by = new ForgeAnonymizer();
          for (const held of ['', '06 39 98 12 34', '+33 (0)6 39 98 12 34']) {
            expect(both(by, held)).toEqual([held, held]);
          }
          expect(write(by, 'Contact', { Phone: null }, [PHONE], over)).toEqual({ Phone: null });
        });

        it('gives two records of a field held unique two numbers, and empties one too short for any', () => {
          const by = new ForgeAnonymizer();
          const rows = ['Mme Brulgant', 'M. Brulgant', '0639981234 (A)', '0639981234 (B)'].map(
            (Tel__c) =>
              write(by, 'Contact', { Tel__c }, [{ ...AS_TEXT, unique: true }], over)['Tel__c'],
          );
          expect(new Set(rows).size).toBe(4);
          for (const written of rows) expect(written).toMatch(FICTION);
          const short = { ...AS_TEXT, length: 8 };
          expect(write(by, 'Contact', { Tel__c: 'Brulgant' }, [short], over)).toEqual({
            Tel__c: null,
          });
        });

        it('looks for none of its words in the texts of the record, where they are any words', () => {
          const row = write(
            new ForgeAnonymizer(),
            'Contact',
            { Phone: 'Bureau', Description: 'Bureau of the north, call 0612345678' },
            [PHONE, { name: 'Description', type: 'textarea', length: 255 }],
            over,
          );
          expect(row.Phone).toMatch(FICTION);
          expect(row.Description).toMatch(/^Bureau of the north, call \D*\d/);
          expect(row.Description).not.toContain('0612345678');
        });

        it('replaces a number typed in the digits of another script, in both modes', () => {
          for (const more of [{}, over]) {
            const by = new ForgeAnonymizer(undefined, 'run-key');
            const drawn = ['٠٥٠ ١٢٣ ٤٥٦٧', '٠٥٥ ٧٦٥ ٤٣٢١'].flatMap((Phone) =>
              [PHONE, AS_TEXT].map(
                (field) => write(by, 'Contact', { [field.name]: Phone }, [field], more)[field.name],
              ),
            );

            for (const written of drawn) expect(written).toMatch(FICTION);
            expect(new Set(drawn).size).toBe(2);
          }
        });

        it('keeps them in the mode standard, which replaces the digits alone', () => {
          const by = new ForgeAnonymizer();
          for (const field of [PHONE, AS_TEXT]) {
            expect(write(by, 'Contact', { [field.name]: 'ask reception' }, [field])).toEqual({
              [field.name]: 'ask reception',
            });
          }
        });
      });

      it('leaves a text named for an email that holds none what its method writes', () => {
        const by = new ForgeAnonymizer();
        const row = write(by, 'Contact', { Email_Language__c: 'French' }, [
          { name: 'Email_Language__c', type: 'string', length: 40 },
        ]);
        expect(row['Email_Language__c']).toMatch(/^fake_[0-9a-f]{8}$/);
      });

      it('writes in a text the address the record of whoever it names was given, met before or after', () => {
        const by = new ForgeAnonymizer();
        const note = (text: string): string =>
          String(
            write(by, 'Case', { Description: text }, [], {
              redact: ['Description'],
            })['Description'],
          );
        const contact = (Email: string, id: string): unknown =>
          write(by, 'Contact', { Email }, [{ name: 'Email', type: 'email' }], { sourceIds: [id] })[
            'Email'
          ];

        const ahead = note('Ask bob@acme.com');
        const jane = contact('jane@acme.com', '003A');
        expect(note('Write to jane@acme.com.')).toBe(`Write to ${jane}.`);
        expect(`Ask ${contact('bob@acme.com', '003B')}`).toBe(ahead);
      });
    });

    it('puts every address a method left in a text field of the category under .invalid', () => {
      const [generalized] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Backup_Email__c: 'Ops <ops@source.com>' }],
        sourceIds: ['003000000000001'],
        fields: [{ name: 'Backup_Email__c', type: 'string', length: 255 }],
        methods: { email: 'generalize' },
      });
      // Another run: one gives an address one made-up address, whatever its method.
      const [faked] = new ForgeAnonymizer().anonymize({
        objectApiName: 'Contact',
        records: [{ Backup_Email__c: 'ops@source.com' }],
        sourceIds: ['003000000000001'],
        fields: [{ name: 'Backup_Email__c', type: 'string', length: 255 }],
        methods: { email: 'fake' },
      });

      // `generalize` keeps what follows the `@`: the domain, delivered nowhere now.
      expect(generalized['Backup_Email__c']).toBe('***@source.com.invalid');
      // An address where one was.
      expect(faked['Backup_Email__c']).toMatch(/^fake_[0-9a-f]{8}@example\.invalid$/);
    });

    it('writes a fictional number for every method that leaves one, the same for the same number', () => {
      for (const method of ['fake', 'mask', 'preserve_format', 'shuffle'] as const) {
        const anonymizerOfRun = new ForgeAnonymizer(undefined, 'run key');
        const rows = anonymizerOfRun.anonymize({
          objectApiName: 'Contact',
          records: [
            { Phone: '06 12 34 56 78', MobilePhone: '0612345678' },
            { Phone: '', MobilePhone: null },
          ],
          sourceIds: ['003000000000001', '003000000000002'],
          fields: [
            { name: 'Phone', type: 'phone' },
            { name: 'MobilePhone', type: 'phone' },
          ],
          methods: { phone: method },
        });

        // Each in the layout of the number it replaces, the same number.
        expect(String(rows[0]['Phone'])).toMatch(/^06 39 98 \d{2} \d{2}$/);
        expect(rows[0]['MobilePhone']).toBe(String(rows[0]['Phone']).replace(/\D/g, ''));
        // Nothing held, nothing written: `fake` gave an empty field a number.
        expect(rows[1]).toEqual({ Phone: '', MobilePhone: null });
      }
    });

    it('fits the fictional number to a short text field, and leaves a method that writes no number to it', () => {
      const [national] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ SMS_Number__c: '0612345678' }],
        sourceIds: ['003000000000001'],
        fields: [{ name: 'SMS_Number__c', type: 'string', length: 10 }],
        methods: {},
      });
      const [hashed] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Phone: '0612345678' }],
        sourceIds: ['003000000000001'],
        fields: [{ name: 'Phone', type: 'phone' }],
        methods: { phone: 'hash' },
      });

      expect(String(national['SMS_Number__c'])).toMatch(/^063998\d{4}$/);
      expect(String(hashed['Phone'])).toMatch(/^[0-9a-f]{32}$/);
    });

    it('writes an address into every email field, whatever the method made of it', () => {
      const rows = anonymizer.anonymize({
        objectApiName: 'Account',
        records: [
          { PersonEmail: 'one@source.com', Backup_Email__c: 'b@source.com', Other__c: 'x' },
        ],
        sourceIds: ['001000000000001'],
        fields: [
          { name: 'PersonEmail', type: 'email' },
          { name: 'Backup_Email__c', type: 'email' },
        ],
        methods: { email: 'hash' },
      });

      // A hash alone is refused by the email field; kept as the local part, it is not.
      for (const field of ['PersonEmail', 'Backup_Email__c']) {
        expect(String(rows[0][field])).toMatch(/^[0-9a-f]{32}@example\.invalid$/);
      }
      expect(rows[0]['Other__c']).toBe('x');

      const [redacted] = anonymizer.anonymize({
        objectApiName: 'Account',
        records: [{ PersonEmail: 'one@source.com' }],
        sourceIds: ['001000000000001'],
        fields: [{ name: 'PersonEmail', type: 'email' }],
        methods: { email: 'fake' },
      });
      // `fake` gives a person account's email the persona's address, as it
      // gives a contact's, under the domain no mail reaches.
      expect(String(redacted['PersonEmail'])).toMatch(
        /^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/,
      );
    });

    it('leaves an email field empty when the method empties it', () => {
      const [row] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Email: 'one@source.com' }],
        sourceIds: ['003000000000001'],
        fields: [{ name: 'Email', type: 'email' }],
        methods: { email: 'nullify' },
      });

      expect(row['Email']).toBeNull();
    });

    it('keys each row to its source record, and gives it no Id it did not have', () => {
      const records = [{ FirstName: 'Ann' }, { FirstName: 'Bob' }];
      const request = {
        objectApiName: 'Contact',
        records,
        sourceIds: ['003000000000001', '003000000000002'],
        fields: [{ name: 'FirstName', type: 'string' }],
        methods: {},
      };

      const first = anonymizer.anonymize(request);
      const again = anonymizer.anonymize(request);

      // The same record draws the same persona, whichever call it comes in.
      expect(again).toEqual(first);
      expect(first.every((row) => !('Id' in row))).toBe(true);
      expect(records).toEqual([{ FirstName: 'Ann' }, { FirstName: 'Bob' }]);
    });
  });

  describe('runAnonymization', () => {
    const node = (objectApiName: string, overrides: Partial<ForgeGraphNode>): ForgeGraphNode => ({
      objectApiName,
      recordCount: 1,
      fieldCount: 3,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: [],
      anonymizeFields: [],
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 2,
      estimatedSizeMB: 0,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
      ...overrides,
    });
    const graph: ForgeGraph = {
      nodes: [
        node('Contact', { piiFields: ['Email', 'Phone'], anonymizeFields: ['Email'] }),
        node('Lead', { piiFields: ['Email'], anonymizeFields: ['Email'], included: false }),
        node('Account', { piiFields: ['Phone'] }),
      ],
      edges: [],
      totalRecords: 3,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };

    it('takes the fields selected on each node, copied or not, and the methods sent', () => {
      // A node left out of the copy can still have a required parent fetched.
      // A node with nothing selected says so: the user deselected its fields.
      expect(runAnonymization(true, graph, { email: 'hash' })).toEqual({
        fields: { Contact: ['Email'], Lead: ['Email'], Account: [] },
        methods: { email: 'hash' },
      });
    });

    it('anonymizes nothing with the toggle off, whatever the nodes select', () => {
      expect(runAnonymization(false, graph, { email: 'hash' })).toBeUndefined();
    });

    it('leaves a node that names no personal field to what the detector names at the write', () => {
      // A starter template's graph: no field of any object is known yet, though
      // a run may have counted those of one.
      const personalFieldsOf = (fields: Array<{ name: string; type: string }>): string[] =>
        fields.filter((f) => f.type === 'email').map((f) => f.name);
      const starter: ForgeGraph = {
        ...graph,
        nodes: [node('Contact', { fieldCount: 0 }), node('Account', {})],
      };

      const run = runAnonymization(true, starter, {}, personalFieldsOf);

      expect(run?.fields).toEqual({});
      expect(run?.personalFieldsOf).toBe(personalFieldsOf);
    });

    it('carries the class the org gives each field it classifies', () => {
      const classified: ForgeGraph = {
        ...graph,
        nodes: [
          node('Contact', {
            piiFields: ['Card_Ref__c', 'Reference__c'],
            anonymizeFields: ['Card_Ref__c', 'Reference__c'],
            orgClassified: {
              Card_Ref__c: { complianceGroups: ['PCI'], classification: 'PCI' },
              Reference__c: { complianceGroups: ['GDPR'], classification: 'PII' },
            },
          }),
        ],
      };
      expect(runAnonymization(true, classified)?.classes).toEqual({
        Contact: { Card_Ref__c: 'PCI', Reference__c: 'PII' },
      });
    });
  });

  describe('a field the org classifies', () => {
    it("takes financial data's method for a field in PCI whose name says nothing, and keeps its own otherwise", () => {
      expect(anonymizer.categorizeField('Ref__c', 'string', 'PCI')).toBe('financial');
      expect(anonymizer.categorizeField('Ref__c', 'string', 'PII')).toBe('other');
      expect(anonymizer.categorizeField('Email', 'email', 'PCI')).toBe('email');
    });

    it('anonymizes a field in PCI with the method Review holds for financial data', () => {
      const rows = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Ref__c: '4111 1111 1111 1111' }],
        sourceIds: ['003000000000001AAA'],
        fields: [{ name: 'Ref__c', type: 'string', classification: 'PCI' }],
        methods: { financial: 'redact', other: 'nullify' },
      });
      expect(rows[0].Ref__c).toBe('[REDACTED]');
    });
  });

  describe('a person’s number held as a number, in the mode everything', () => {
    /** What a run writes of a record that holds `fields`, each anonymized. */
    const written = (
      fields: readonly NumberField[],
      over: Partial<Parameters<ForgeAnonymizer['anonymize']>[0]> = {},
      by = new ForgeAnonymizer(undefined, 'run-key'),
    ): Record<string, unknown> =>
      by.anonymize({
        objectApiName: 'Patient__c',
        records: [rowOf(fields)],
        sourceIds: ['a01000000000001'],
        fields: [...fields],
        methods: {},
        everything: true,
        ...over,
      })[0];

    it('writes a number made up in its place, of the digits the field takes', () => {
      const row = written(PERSONAL_NUMBERS);
      for (const { name, value, precision } of PERSONAL_NUMBERS) {
        expect(typeof row[name], name).toBe('number');
        expect(row[name], name).not.toBe(value);
        expect(String(row[name]).length, name).toBeLessThanOrEqual(precision);
      }
      for (const { name } of PHONE_NUMBERS) expect(isFictional(row[name]), name).toBe(true);
      for (const { name, value } of IDENTITY_NUMBERS) {
        expect(String(row[name]), name).toHaveLength(String(value).length);
      }
      // With its country code where it had one and the field takes it.
      expect(String(row.Mobile__c)).toHaveLength(11);
      expect(String(row.Telephone__c)).toHaveLength(9);
    });

    it('selects those fields of a describe, and none that counts, costs, refers to a thing or is computed', () => {
      const detector = new PIIDetector();
      const run = runAnonymization(
        true,
        { nodes: [], edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
        {},
        (fields) => personalFieldsByApiName(detector, fields),
        'everything',
      );
      expect(
        fieldsAnonymizedOn(
          { ...run!, fields: { Patient__c: [] }, shown: { Patient__c: new Set() } },
          'Patient__c',
          [...LOOK_ALIKES, ...PERSONAL_NUMBERS, ...COMPUTED_NUMBERS],
        ).sort(),
      ).toEqual(PERSONAL_NUMBERS.map((field) => field.name).sort());
    });

    it('writes the same number for the same one, whatever the object, the field and the way a read gives it', () => {
      const by = new ForgeAnonymizer(undefined, 'run-key');
      const { Mobile__c } = written([numberField('Mobile__c', 33_612_345_678)], {}, by);
      for (const held of ['33612345678.0', '3.3612345678E10', '33612345678']) {
        const row = written([numberField('Phone_Number__c', held)], { objectApiName: 'Lead' }, by);
        expect(row.Phone_Number__c, held).toBe(Mobile__c);
      }
    });

    it('gives each record of a field held unique a number of its own, and leaves an empty one empty', () => {
      const by = new ForgeAnonymizer(undefined, 'run-key');
      for (const required of [undefined, true as const]) {
        const field = {
          ...numberField('Mobile__c', 0),
          unique: true,
          ...(required ? { required } : {}),
        };
        const rows = by.anonymize({
          objectApiName: required ? 'Lead' : 'Contact',
          records: Array.from({ length: 500 }, (_, i) => ({ Mobile__c: 33_612_345_000 + i })),
          sourceIds: Array.from({ length: 500 }, (_, i) => `003${i}`),
          fields: [field],
          methods: {},
          everything: true,
        });
        expect(new Set(rows.map((row) => row.Mobile__c)).size).toBe(500);
        expect(rows.every((row) => isFictional(row.Mobile__c))).toBe(true);
      }
      const empty = { records: [{ Mobile__c: null }] };
      expect(written([numberField('Mobile__c', 0)], empty)).toEqual({ Mobile__c: null });
      // Nor is a 0 anyone's: an unanswered field of a form, a default.
      expect(written([numberField('Mobile__c', 0)])).toEqual({ Mobile__c: 0 });
    });

    it('empties it where Review empties its category, but for one the target requires', () => {
      const fields = [numberField('Mobile__c', 33_612_345_678), numberField('NIR__c', 185_077_512)];
      const methods = { phone: 'nullify', ssn_id: 'nullify' } as const;
      expect(written(fields, { methods })).toEqual({ Mobile__c: null, NIR__c: null });
      const required = fields.map((field) => ({ ...field, required: true as const }));
      const row = written(fields, { methods, fields: required });
      expect(isFictional(row.Mobile__c)).toBe(true);
      expect(String(row.NIR__c)).toHaveLength(9);
      // Any other method writes a text, which a number field refuses.
      const redacted = written(fields, { methods: { phone: 'redact', ssn_id: 'hash' } });
      expect(isFictional(redacted.Mobile__c)).toBe(true);
      expect(typeof redacted.NIR__c).toBe('number');
    });

    it('replaces it in the texts of its record too', () => {
      const row = written(PHONE_NUMBERS, {
        records: [{ Mobile__c: 33_612_345_678, Notes__c: 'Call 33612345678 on Monday' }],
        fields: [PHONE_NUMBERS[0], { name: 'Notes__c', type: 'textarea', length: 255 }],
      });
      expect(row.Notes__c).toMatch(/^Call .*\d on Monday$/);
      expect(row.Notes__c).not.toContain('612345678');
    });

    it('is left to the mode standard as it was: emptied where the detector names it', () => {
      const row = written(PERSONAL_NUMBERS, { everything: false });
      for (const { name } of PERSONAL_NUMBERS) expect(row[name], name).toBeNull();
    });
  });

  describe('the mode everything', () => {
    it('puts a company’s name in the name category, made up as one', () => {
      expect(anonymizer.categorizeField('Company', 'string')).toBe('name');
      expect(anonymizer.categorizeField('SuppliedCompany', 'string')).toBe('name');
    });

    it('anonymizes, on an object read from outside the graph, the names, the address and the long text the detector leaves', () => {
      const detected = (fields: Array<{ name: string; type: string }>): string[] =>
        fields.filter((f) => f.type === 'email').map((f) => f.name);
      const graph: ForgeGraph = {
        nodes: [],
        edges: [],
        totalRecords: 0,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      };
      const fields = [
        { name: 'Email', type: 'email' },
        { name: 'Name', type: 'string' },
        { name: 'BillingCity', type: 'string' },
        { name: 'Description', type: 'textarea' },
        { name: 'AnnualRevenue', type: 'currency' },
      ];

      const standard = runAnonymization(true, graph, {}, detected);
      const everything = runAnonymization(true, graph, {}, detected, 'everything');

      expect(standard?.personalFieldsOf?.(fields, 'Account')).toEqual(['Email']);
      expect(standard?.everything).toBeUndefined();
      expect(everything?.everything).toBe(true);
      expect(everything?.personalFieldsOf?.(fields, 'Account')).toEqual([
        'Email',
        'Name',
        'BillingCity',
        'Description',
      ]);
    });

    it('anonymizes what the mode names in the describe of an object whose node was read in another mode, and leaves what was taken out of the selection', () => {
      const detected = (fields: Array<{ name: string }>): string[] =>
        fields.filter((f) => /^(?:Phone|Backup_Phone__c)$/.test(f.name)).map((f) => f.name);
      const node: ForgeGraph['nodes'][number] = {
        objectApiName: 'Account',
        recordCount: 1,
        fieldCount: 8,
        status: 'idle',
        progress: 0,
        included: true,
        // Read in the standard mode: the name and the text are not named.
        piiFields: ['Phone', 'Backup_Phone__c', 'Badge__c'],
        // The user took the backup phone and what the org classifies out of it.
        anonymizeFields: ['Phone'],
        orgClassified: { Badge__c: { complianceGroups: ['GDPR'], classification: 'PII' } },
        level: 0,
        successCount: 0,
        failureCount: 0,
        errors: [],
        createableFieldCount: 7,
        estimatedSizeMB: 0,
        estimatedApiCalls: 1,
        batchStrategy: 'auto',
      };
      const graph: ForgeGraph = {
        nodes: [node],
        edges: [],
        totalRecords: 1,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      };
      const described = [
        { name: 'Id', type: 'id', createable: false, updateable: false },
        { name: 'Name', type: 'string', createable: true, updateable: true },
        { name: 'Phone', type: 'phone', createable: true, updateable: true },
        { name: 'Backup_Phone__c', type: 'phone', createable: true, updateable: true },
        { name: 'Badge__c', type: 'string', createable: true, updateable: true },
        { name: 'Description', type: 'textarea', createable: true, updateable: true },
        // Computed by the org: never written, so never anonymized.
        { name: 'Summary__c', type: 'textarea', createable: false, updateable: false },
        { name: 'AnnualRevenue', type: 'currency', createable: true, updateable: true },
        { name: 'Site', type: 'string', createable: true, updateable: true },
        { name: 'Patient__c', type: 'reference', createable: true, updateable: true },
      ];
      const fieldsOf = (
        mode: 'standard' | 'everything' | undefined,
        read: ForgeGraph,
        object = 'Account',
      ): string[] =>
        fieldsAnonymizedOn(runAnonymization(true, read, {}, detected, mode)!, object, described);

      expect(fieldsOf('everything', graph)).toEqual(['Phone', 'Name', 'Description']);
      // Named by a node read in the mode, and taken out of it: written as read.
      const chosen = {
        ...graph,
        nodes: [{ ...node, piiFields: [...node.piiFields, 'Name', 'Description'] }],
      };
      expect(fieldsOf('everything', chosen)).toEqual(['Phone']);
      // The standard mode takes the selection as it stands.
      expect(fieldsOf('standard', graph)).toEqual(['Phone']);
      expect(fieldsOf(undefined, graph)).toEqual(['Phone']);
      // An object no node knows the fields of, as before.
      expect(fieldsOf('standard', { ...graph, nodes: [] })).toEqual(['Phone', 'Backup_Phone__c']);
      // Nor a node that names what the org classifies and nothing else: its
      // object was never described, and only Badge__c was there to take out.
      const classifiedAlone = {
        ...graph,
        nodes: [{ ...node, fieldCount: 0, piiFields: ['Badge__c'], anonymizeFields: [] }],
      };
      expect(fieldsOf('standard', classifiedAlone)).toEqual(['Phone', 'Backup_Phone__c']);

      // A lookup an earlier version, or a template it saved, selected for its name.
      const lookup = {
        ...graph,
        nodes: [
          {
            ...node,
            piiFields: [...node.piiFields, 'Patient__c'],
            anonymizeFields: ['Patient__c', ...node.anonymizeFields],
          },
        ],
      };
      expect(fieldsOf('standard', lookup)).toEqual(['Phone']);
      expect(fieldsOf('everything', lookup)).toEqual(['Phone', 'Name', 'Description']);

      // A field anonymized whole is no short text read for what it holds.
      expect(
        runAnonymization(true, graph, {}, (fields) => [...detected(fields), 'Site'], 'everything')
          ?.shortTextsOf?.('Account', described)
          .map((f) => f.name),
      ).toEqual([]);
    });

    it('empties the birthdate and the state, and redacts the long text with the values the row was given', () => {
      const salted = new ForgeAnonymizer(undefined, 'run-key');
      const fields: PIIFieldInfo[] = [
        { name: 'FirstName', type: 'string' },
        { name: 'LastName', type: 'string' },
        { name: 'Email', type: 'email' },
        { name: 'Birthdate', type: 'date' },
        { name: 'MailingState', type: 'string' },
        { name: 'Description', type: 'textarea' },
      ];
      const original = {
        Id: '003000000000001AAA',
        FirstName: 'Ottoline',
        LastName: 'Quenneville',
        Email: 'ottoline.q@mail.test',
        Birthdate: '1984-03-09',
        MailingState: 'ME',
        Description:
          'Met Ottoline Quenneville; write to ottoline.q@mail.test. Wants the premium plan.',
      };

      const [row] = salted.anonymize({
        objectApiName: 'Contact',
        records: [original],
        sourceIds: ['003000000000001AAA'],
        fields,
        methods: {},
        everything: true,
      });

      expect(row.Birthdate).toBeNull();
      expect(row.MailingState).toBeNull();
      expect(row.FirstName).not.toBe('Ottoline');
      expect(row.Description).toBe(
        `Met ${String(row.FirstName)} ${String(row.LastName)}; write to ${String(row.Email)}. ` +
          'Wants the premium plan.',
      );

      // Standard: the category's method — the text of `other` emptied, the state as `address` says.
      const [kept] = salted.anonymize({
        objectApiName: 'Contact',
        records: [original],
        sourceIds: ['003000000000001AAA'],
        fields,
        methods: {},
      });
      expect(kept.Description).toBeNull();
      expect(kept.MailingState).not.toBeNull();
    });

    it("writes another machine's address over that of a machine in the headers of an email, never a phone number", () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'EmailMessage',
        records: [{ Headers: 'Received: from mail.example ([203.0.113.7]) by mx.example' }],
        sourceIds: ['02s000000000001AAA'],
        fields: [{ name: 'Headers', type: 'textarea', length: 32000 }],
        methods: {},
        everything: true,
      });

      expect(row.Headers).not.toContain('203.0.113.7]');
      expect(row.Headers).toMatch(
        /^Received: from mail\.example \(\[(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}\]\) by mx\.example$/,
      );
    });

    it("makes up a quote's street and city and the parts of an address an admin added, and empties their states, countries and coordinates", () => {
      const fields: PIIFieldInfo[] = [
        { name: 'QuoteToCity', type: 'string', compoundFieldName: 'QuoteToAddress' },
        { name: 'AdditionalCountry', type: 'string' },
        { name: 'Home__Street__s', type: 'textarea', compoundFieldName: 'Home__c' },
        { name: 'Home__City__s', type: 'string' },
        { name: 'Home__StateCode__s', type: 'picklist' },
        { name: 'Home__Country__s', type: 'string' },
        { name: 'Home__Latitude__s', type: 'double' },
        { name: 'DropRegionState', type: 'string', compoundFieldName: 'DropAddress' },
      ];
      const original = {
        QuoteToCity: 'Loctudy',
        AdditionalCountry: 'France',
        Home__Street__s: '4 quai de la Loire',
        Home__City__s: 'Loctudy',
        Home__StateCode__s: '29',
        Home__Country__s: 'France',
        Home__Latitude__s: 47.83,
        DropRegionState: 'Bretagne',
      };

      const [row] = anonymizer.anonymize({
        objectApiName: 'Quote',
        records: [original],
        sourceIds: ['0Q0000000000001AAA'],
        fields,
        methods: {},
        everything: true,
      });

      expect(row).toEqual({
        QuoteToCity: expect.stringMatching(/^(?!Loctudy).+/),
        AdditionalCountry: null,
        Home__Street__s: expect.stringMatching(/^(?!4 quai).+/),
        Home__City__s: expect.stringMatching(/^(?!Loctudy).+/),
        Home__StateCode__s: null,
        Home__Country__s: null,
        Home__Latitude__s: null,
        DropRegionState: null,
      });
    });

    it('unticks a checkbox that says something of a person whatever the method, one its label alone tells among them', () => {
      const methods = { other: 'fake', ssn_id: 'mask' } as const;
      const [row] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Has_Disability__c: true, Flag_3__c: true, Flag_9__c: false }],
        sourceIds: ['003000000000001AAA'],
        fields: [
          { name: 'Has_Disability__c', type: 'boolean' },
          { name: 'Flag_3__c', type: 'boolean', label: 'Union membership' },
          { name: 'Flag_9__c', type: 'boolean', classification: 'PII', required: true },
        ],
        methods,
        everything: true,
      });

      expect(row).toEqual({ Has_Disability__c: false, Flag_3__c: false, Flag_9__c: false });
    });

    describe('the name of a person account, which the org composes and the run does not write', () => {
      /** An account of a person: its row holds no `Name`, which the source does. */
      const noted = (fields: Array<{ name: string; type: string }>, row = {}) =>
        new ForgeAnonymizer(undefined, 'run-key').anonymize({
          objectApiName: 'Account',
          records: [
            {
              FirstName: 'Ottoline',
              LastName: 'Quenneville',
              Description: 'Called Ottoline Quenneville on Monday.',
              Site: 'Ottoline Quenneville',
              ...row,
            },
          ],
          asRead: (_row, field) => (field === 'Name' ? ['Ottoline Quenneville'] : []),
          sourceIds: ['001000000000001AAA'],
          fields,
          texts: [{ name: 'Site', type: 'string', length: 80 }],
          methods: {},
          everything: true,
        })[0];
      const string = (name: string) => ({ name, type: 'string' });
      const note = { name: 'Description', type: 'textarea' };

      it('takes in its texts the first and the last name the run writes on it', () => {
        const row = noted([string('Name'), string('FirstName'), string('LastName'), note]);

        expect(row.FirstName).not.toBe('Ottoline');
        expect(row.LastName).not.toBe('Quenneville');
        const name = `${String(row.FirstName)} ${String(row.LastName)}`;
        expect(row.Description).toBe(`Called ${name} on Monday.`);
        expect(row.Site).toBe(name);
        expect(row).not.toHaveProperty('Name');
      });

      it('takes the one of the two the row holds', () => {
        const row = noted([string('Name'), string('FirstName'), string('LastName'), note], {
          FirstName: null,
        });

        expect(row.Description).toBe(`Called ${String(row.LastName)} on Monday.`);
      });

      it('is [REDACTED] where the run was asked for the whole name alone, the two written as read', () => {
        const row = noted([string('Name'), note]);

        expect(row).toMatchObject({ FirstName: 'Ottoline', LastName: 'Quenneville' });
        expect(row.Description).toBe('Called [REDACTED] on Monday.');
      });

      it('is [REDACTED] where the row holds neither of the two', () => {
        const row = noted([string('Name'), string('FirstName'), string('LastName'), note], {
          FirstName: null,
          LastName: null,
        });

        expect(row.Description).toBe('Called [REDACTED] on Monday.');
      });
    });

    it('empties no field a row does not hold: a target without person accounts refused every account for the birthdate written back into it', () => {
      // The fields are those of the source; the row has lost the ones the
      // target lacks, and those the user excluded.
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Account',
        records: [{ Id: '001000000000001AAA', Name: 'Quenneville & Co' }],
        sourceIds: ['001000000000001AAA'],
        fields: [
          { name: 'Name', type: 'string' },
          { name: 'PersonBirthdate', type: 'date' },
          { name: 'BillingState', type: 'string' },
          { name: 'Description', type: 'textarea' },
        ],
        methods: {},
        everything: true,
      });

      expect(Object.keys(row).sort()).toEqual(['Id', 'Name']);
    });
  });

  describe('a long text redacted in the mode standard', () => {
    it('redacts the texts it is given where they stand, with the values the row was given, and touches nothing else', () => {
      const salted = new ForgeAnonymizer(undefined, 'run-key');
      const original = {
        LastName: 'Quenneville',
        Email: 'ottoline.q@mail.test',
        Birthdate: '1984-03-09',
        Description:
          'Met Quenneville, 06 12 34 56 78, ottoline.q@mail.test. Wants the premium plan.',
        Notes__c: 'Nothing about anyone.',
      };

      const [row] = salted.anonymize({
        objectApiName: 'Contact',
        records: [original],
        sourceIds: ['003000000000001AAA'],
        fields: [
          { name: 'LastName', type: 'string' },
          { name: 'Email', type: 'email' },
        ],
        methods: {},
        redact: ['Description', 'Notes__c'],
      });

      expect(row.LastName).not.toBe('Quenneville');
      expect(String(row.Description)).toContain(`Met ${String(row.LastName)}, `);
      expect(String(row.Description)).toContain('Wants the premium plan.');
      expect(String(row.Description)).not.toContain('06 12 34 56 78');
      expect(String(row.Description)).not.toContain('ottoline.q@mail.test');
      expect(row.Notes__c).toBe('Nothing about anyone.');
      // A birthdate is the mode everything's alone: never emptied for a text redacted.
      expect(row.Birthdate).toBe('1984-03-09');
      expect(row).not.toHaveProperty('Id');
    });

    it('takes out of the text the part of the row’s address it masks, as the field now holds it', () => {
      // Every field it masks is known to the redaction, an address part
      // among them, as a rewind's replay masks them: a Frozen dataset's
      // description kept its record's street.
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          { MailingStreet: '3 rue des Lilas', Description: 'She lives at 3 rue des Lilas.' },
        ],
        sourceIds: ['003000000000001AAA'],
        fields: [{ name: 'MailingStreet', type: 'textarea' }],
        methods: {},
        redact: ['Description'],
      });

      expect(row.MailingStreet).not.toBe('3 rue des Lilas');
      expect(String(row.Description)).not.toContain('3 rue des Lilas');
      expect(String(row.Description)).toMatch(/^She lives at .+\.$/);
    });

    it('redacts a text of a row with no other field to mask', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Case',
        records: [{ Subject: 'Refund', Description: 'Call 06 12 34 56 78 back.' }],
        sourceIds: ['500000000000001AAA'],
        fields: [],
        methods: {},
        redact: ['Description'],
      });
      expect(row.Subject).toBe('Refund');
      expect(String(row.Description)).not.toContain('06 12 34 56 78');
      expect(String(row.Description)).toMatch(/^Call .+ back\.$/);
    });
  });

  it('holds a redacted text to the length its field is given, cut at a word', () => {
    // 40 characters as the source holds them, longer once the address is one under example.invalid.
    const text = `Call back ${'x'.repeat(20)} jo@ab.fr`;
    const redact = (length?: number): unknown =>
      new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Case',
        records: [{ Description: text }],
        sourceIds: ['500000000000001AAA'],
        fields: [
          { name: 'Description', type: 'textarea', ...(length !== undefined ? { length } : {}) },
        ],
        methods: {},
        everything: true,
      })[0].Description;

    expect(String(redact()).length).toBeGreaterThan(40);
    expect(redact(40)).toBe(`Call back ${'x'.repeat(20)}`);
  });

  describe('a personal field the target holds unique', () => {
    const SSNS = ['123-45-6789', '987-65-6789', '555-44-3333'];
    /** Three contacts' social security numbers, anonymized with `method` in a field held unique or not. */
    const ssns = (
      anonymizer: ForgeAnonymizer,
      method: AnonymizationMethod | undefined,
      unique = true,
    ): unknown[] =>
      anonymizer
        .anonymize({
          objectApiName: 'Contact',
          records: SSNS.map((ssn) => ({ Customer_SSN__c: ssn })),
          sourceIds: ['003000000000001AAA', '003000000000002AAA', '003000000000003AAA'],
          fields: [
            { name: 'Customer_SSN__c', type: 'string', length: 11, ...(unique ? { unique } : {}) },
          ],
          methods: method ? { ssn_id: method } : {},
        })
        .map((row) => row['Customer_SSN__c']);

    it('writes each value a pseudonym of its own, never [REDACTED] on every row', () => {
      // The category's default, redact, wrote the same constant on the three:
      // the target refused the second and the third as duplicates of the first.
      expect(ssns(new ForgeAnonymizer(), undefined, false)).toEqual([
        '[REDACTED]',
        '[REDACTED]',
        '[REDACTED]',
      ]);

      const written = ssns(new ForgeAnonymizer(), undefined);
      expect(new Set(written).size).toBe(3);
      for (const [i, value] of written.entries()) {
        expect(value).toMatch(/^[a-z0-9]{11}$/);
        expect(value).not.toBe(SSNS[i]);
      }
    });

    it.each<AnonymizationMethod>([
      'fake',
      'mask',
      'hash',
      'redact',
      'shuffle',
      'preserve_format',
      'age_band',
      'generalize',
    ])('keeps two values apart under %s, within the field', (method) => {
      const written = ssns(new ForgeAnonymizer(), method);
      expect(new Set(written).size).toBe(3);
      expect(written.every((v) => typeof v === 'string' && v.length <= 11)).toBe(true);
      expect(written.some((v, i) => v === SSNS[i])).toBe(false);
    });

    it.each<AnonymizationMethod>(['nullify', 'constant', 'truncate'])(
      'empties the field under %s: an empty value repeats without a refusal',
      (method) => {
        expect(ssns(new ForgeAnonymizer(), method)).toEqual([null, null, null]);
      },
    );

    it('gives a value the pseudonym it had on an earlier page of the run, and another run another', () => {
      const run = new ForgeAnonymizer();
      const first = ssns(run, undefined);
      expect(ssns(run, undefined)).toEqual(first);
      expect(ssns(new ForgeAnonymizer(), undefined)).not.toEqual(first);
    });

    it('empties a unique number, which no pseudonym of letters fits, rather than write one value in every row', () => {
      const anonymize = (type: string, values: unknown[]) =>
        new ForgeAnonymizer()
          .anonymize({
            objectApiName: 'Contact',
            records: values.map((value) => ({ SSN__c: value })),
            sourceIds: values.map((_, i) => `00300000000000${i}AAA`),
            fields: [{ name: 'SSN__c', type, unique: true }],
            methods: {},
          })
          .map((row) => row['SSN__c']);

      // redact wrote [REDACTED] in both: refused as text, and as the second.
      expect(anonymize('double', [123456789, 987654321])).toEqual([null, null]);
      // Read as text from a number field, it is still a number the field takes.
      expect(anonymize('double', ['123456789', '987654321'])).toEqual([null, null]);
      expect(anonymize('double', [null, 0])).toEqual([null, null]);
    });

    it.each([200, 2000])(
      'gives each of %s rows a number, or a text, of its own where the target requires the field',
      (count) => {
        // Made up where it would be emptied, the number was 0 in every row:
        // the target refused each one after the first.
        const rows = new ForgeAnonymizer(undefined, 'run-key').anonymize({
          objectApiName: 'Contact',
          records: Array.from({ length: count }, (_, n) => ({
            National_Id_Number__c: 10_000_000 + n,
            Tax_Ref__c: `T-${n}`,
          })),
          sourceIds: Array.from({ length: count }, (_, n) => `003${n}`),
          fields: [
            { name: 'National_Id_Number__c', type: 'double', unique: true, required: true },
            { name: 'Tax_Ref__c', type: 'string', length: 12, unique: true, required: true },
          ],
          methods: { ssn_id: 'nullify', other: 'nullify' },
        });

        const numbers = rows.map((row) => row['National_Id_Number__c']);
        expect(new Set(numbers).size).toBe(count);
        expect(numbers.every((v, n) => typeof v === 'number' && v !== 10_000_000 + n)).toBe(true);
        const texts = rows.map((row) => String(row['Tax_Ref__c']));
        expect(new Set(texts).size).toBe(count);
        expect(texts.every((v) => v.length > 0 && v.length <= 12 && !v.startsWith('T-'))).toBe(
          true,
        );
      },
    );

    it('leaves an empty value empty, and an address in a unique email field under .invalid', () => {
      const [row] = new ForgeAnonymizer().anonymize({
        objectApiName: 'Contact',
        records: [{ Customer_SSN__c: '', Login__c: 'jo@client.fr' }],
        sourceIds: ['003000000000001AAA'],
        fields: [
          { name: 'Customer_SSN__c', type: 'string', unique: true },
          { name: 'Login__c', type: 'email', length: 80, unique: true },
        ],
        methods: {},
      });
      expect(row['Customer_SSN__c']).toBe('');
      expect(row['Login__c']).toMatch(/^[a-z0-9]{20}@example\.invalid$/);
    });
  });

  describe('the short texts of the mode everything', () => {
    /** A contact as the source holds it: his IBAN and his name typed in a reference field. */
    const CONTACT = {
      FirstName: 'Ottoline',
      LastName: 'Quenneville',
      Reference__c: 'FR76 3000 6000 0112 3456 7890 189 Ottoline Quenneville',
      Order_Number__c: '0123456789',
      Product_Ref__c: 'REF-2024-000123',
      Title: 'Buyer',
    };
    const NAMES: PIIFieldInfo[] = [
      { name: 'FirstName', type: 'string' },
      { name: 'LastName', type: 'string' },
    ];
    const TEXTS: PIIFieldInfo[] = [
      { name: 'Reference__c', type: 'string', length: 80 },
      { name: 'Order_Number__c', type: 'string', length: 20 },
      { name: 'Product_Ref__c', type: 'string', length: 20 },
      { name: 'Title', type: 'string', length: 128 },
      { name: 'Nickname__c', type: 'string', length: 40 },
    ];

    it('takes the IBAN and the name of the record out of a reference field, and leaves its codes', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [CONTACT],
        sourceIds: ['003000000000001AAA'],
        fields: NAMES,
        methods: {},
        everything: true,
        texts: TEXTS,
      });

      expect(row.FirstName).not.toBe('Ottoline');
      expect(row.Reference__c).toBe(`[IBAN] ${String(row.FirstName)} ${String(row.LastName)}`);
      // An order number of ten digits and a product's reference are codes, not a phone.
      expect(row.Order_Number__c).toBe('0123456789');
      expect(row.Product_Ref__c).toBe('REF-2024-000123');
      expect(row.Title).toBe('Buyer');
      // A short text the row does not hold is not added to it.
      expect(row).not.toHaveProperty('Nickname__c');
    });

    it('leaves a serial number or a VAT number whose groups are a phone’s, by the name of its field', () => {
      const codes = {
        Serial_Number__c: '0123 456 7890',
        Part__c: '415-555-1234',
        VAT_Number__c: 'BE 0412.345.678',
      };
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Asset',
        records: [{ ...codes, Subject__c: '415-555-1234' }],
        sourceIds: ['02i000000000001AAA'],
        fields: [],
        methods: {},
        everything: true,
        texts: [...Object.keys(codes), 'Subject__c'].map((name) => ({ name, type: 'string' })),
      });
      expect(row).toMatchObject(codes);
      expect(row.Subject__c).toMatch(/^\+3363998\d{4}$/);
    });

    it('replaces a card whose groups mix signs or that a date follows, in a short text and in a long one', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          {
            ...CONTACT,
            Department: '4111-1111 1111.1111',
            Title: 'Card 4111 1111 1111 1111 12/27',
            Description: 'Card 4111-1111 1111.1111, exp 12/27',
          },
        ],
        sourceIds: ['003000000000001AAA'],
        fields: [...NAMES, { name: 'Description', type: 'textarea' }],
        methods: {},
        everything: true,
        texts: [...TEXTS, { name: 'Department', type: 'string', length: 80 }],
      });

      // Left whole in the short texts before 1.91.0; the date stays as written.
      expect(row.Department).toBe('[CARD NUMBER]');
      expect(row.Title).toBe('Card [CARD NUMBER] 12/27');
      expect(row.Description).toBe('Card [CARD NUMBER], exp 12/27');
    });

    it('looks for a name of one word alone where its field says a word not known to say no name: Prenom_Patronyme__c, FirstName_Alias__c', () => {
      // Each record's only name field.
      const rows = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          { Prenom_Patronyme__c: 'Martinez', Reference__c: 'Dossier Martinez - 2024' },
          { Prenom_Patronyme__c: 'Martinez-Dean', Reference__c: 'Dossier Martinez-Dean - 2024' },
          { FirstName_Alias__c: 'Garcia', Reference__c: 'Dossier Garcia - 2024' },
          { Prenom_N__c: 'Martinez', Reference__c: 'Dossier Martinez - 2024' },
          { Vorname_N__c: 'Martinez', Reference__c: 'Dossier Martinez - 2024' },
          { FirstName_S__c: 'Martinez', Reference__c: 'Dossier Martinez - 2024' },
        ],
        sourceIds: [
          '003000000000001AAA',
          '003000000000002AAA',
          '003000000000003AAA',
          '003000000000004AAA',
          '003000000000005AAA',
          '003000000000006AAA',
        ],
        fields: [
          { name: 'Prenom_Patronyme__c', type: 'string' },
          { name: 'FirstName_Alias__c', type: 'string' },
          { name: 'Prenom_N__c', type: 'string' },
          { name: 'Vorname_N__c', type: 'string' },
          { name: 'FirstName_S__c', type: 'string' },
        ],
        methods: {},
        everything: true,
        texts: [{ name: 'Reference__c', type: 'string', length: 80 }],
      });

      const [first, second, third] = rows;
      expect(first.Prenom_Patronyme__c).not.toBe('Martinez');
      expect(first.Reference__c).toBe(`Dossier ${String(first.Prenom_Patronyme__c)} - 2024`);
      expect(second.Reference__c).toBe(`Dossier ${String(second.Prenom_Patronyme__c)} - 2024`);
      expect(third.Reference__c).toBe(`Dossier ${String(third.FirstName_Alias__c)} - 2024`);
      // A letter alone beside the first name, N for nom, S for surname.
      const [, , , n, nachname, surname] = rows;
      expect(n.Reference__c).toBe(`Dossier ${String(n.Prenom_N__c)} - 2024`);
      expect(nachname.Reference__c).toBe(`Dossier ${String(nachname.Vorname_N__c)} - 2024`);
      expect(surname.Reference__c).toBe(`Dossier ${String(surname.FirstName_S__c)} - 2024`);
    });

    it('looks for a name of several words alone whatever its field says: VornameName__c, Prenom_Patronyme__c', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          {
            FirstName: 'Dean',
            LastName: 'Martinez',
            VornameName__c: 'Dean Martinez',
            Prenom_Patronyme__c: 'Jane Roe',
            Vorname_Achternaam__c: 'Ana Silva',
            Reference__c: 'Akte Dean Martinez - Schaden 2024',
            Label__c: 'Dossier Jane Roe',
            Title: 'Dean of Students',
            Department: 'File of Ana Silva',
          },
        ],
        sourceIds: ['003000000000001AAA'],
        fields: [
          ...NAMES,
          { name: 'VornameName__c', type: 'string' },
          { name: 'Prenom_Patronyme__c', type: 'string' },
          { name: 'Vorname_Achternaam__c', type: 'string' },
        ],
        methods: {},
        everything: true,
        texts: [
          { name: 'Reference__c', type: 'string', length: 80 },
          { name: 'Label__c', type: 'string', length: 80 },
          { name: 'Title', type: 'string', length: 128 },
          { name: 'Department', type: 'string', length: 80 },
        ],
      });

      expect(row.VornameName__c).not.toBe('Dean Martinez');
      expect(row.Label__c).toBe(`Dossier ${String(row.Prenom_Patronyme__c)}`);
      expect(row.Department).toBe(`File of ${String(row.Vorname_Achternaam__c)}`);
      // The whole name, by whichever of the record's values took it first.
      expect(row.Reference__c).not.toContain('Dean');
      expect(row.Reference__c).not.toContain('Martinez');
      // A first name of one word keeps the rule: the title stays.
      expect(row.Title).toBe('Dean of Students');
    });

    it('looks for a whole name alone where its field says a prénom and a name: Nom_Prenom__c, Prenom_Nom__c', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          {
            Nom_Prenom__c: 'Martinez Dean',
            Prenom_Nom__c: 'Dean Martinez',
            Reference__c: 'Dossier Martinez Dean - sinistre 2024',
            Label__c: 'Contrat de Dean Martinez',
          },
        ],
        sourceIds: ['003000000000001AAA'],
        fields: [
          { name: 'Nom_Prenom__c', type: 'string' },
          { name: 'Prenom_Nom__c', type: 'string' },
        ],
        methods: {},
        everything: true,
        texts: [
          { name: 'Reference__c', type: 'string', length: 80 },
          { name: 'Label__c', type: 'string', length: 80 },
        ],
      });

      expect(row.Nom_Prenom__c).not.toBe('Martinez Dean');
      expect(row.Reference__c).toBe(`Dossier ${String(row.Nom_Prenom__c)} - sinistre 2024`);
      expect(row.Label__c).toBe(`Contrat de ${String(row.Prenom_Nom__c)}`);
    });

    it('looks for a last name alone where its field says first too: the first applicant’s last name', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Loan__c',
        records: [
          {
            First_Applicant_First_Name__c: 'Dean',
            First_Applicant_Last_Name__c: 'Martinez',
            Reference__c: 'Loan of Dean Martinez',
            Label__c: 'Martinez',
          },
        ],
        sourceIds: ['a00000000000001AAA'],
        fields: [
          { name: 'First_Applicant_First_Name__c', type: 'string' },
          { name: 'First_Applicant_Last_Name__c', type: 'string' },
        ],
        methods: {},
        everything: true,
        texts: [
          { name: 'Reference__c', type: 'string', length: 80 },
          { name: 'Label__c', type: 'string', length: 80 },
        ],
      });

      const first = String(row.First_Applicant_First_Name__c);
      const last = String(row.First_Applicant_Last_Name__c);
      expect(last).not.toBe('Martinez');
      expect(row.Reference__c).toBe(`Loan of ${first} ${last}`);
      expect(row.Label__c).toBe(last);
    });

    it('finds in a short text the name a Given_Name__c, an Achternaam__c or a Voornaam_Achternaam__c holds', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Case',
        records: [
          {
            Given_Name__c: 'Dean',
            Achternaam__c: 'Martinez',
            Voornaam_Achternaam__c: 'Anna Visser',
            Label__c: 'Martinez, Dean',
            Subject: 'Dossier Anna Visser - 2024',
            Title__c: 'Dean of Students',
          },
        ],
        sourceIds: ['500000000000001AAA'],
        fields: ['Given_Name__c', 'Achternaam__c', 'Voornaam_Achternaam__c'].map((name) => ({
          name,
          type: 'string',
        })),
        methods: {},
        everything: true,
        texts: ['Label__c', 'Subject', 'Title__c'].map((name) => ({
          name,
          type: 'string',
          length: 80,
        })),
      });

      expect(row.Given_Name__c).not.toBe('Dean');
      expect(row.Label__c).toBe(`${String(row.Achternaam__c)}, ${String(row.Given_Name__c)}`);
      expect(row.Subject).toBe(`Dossier ${String(row.Voornaam_Achternaam__c)} - 2024`);
      expect(row.Title__c).toBe('Dean of Students');
    });

    it('takes the first name beside the last name across one sign, and in a field that holds it alone', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          {
            FirstName: 'Dean',
            LastName: 'Martinez',
            Alias__c: 'dean.martinez',
            Sort_Name__c: 'MARTINEZ, Dean',
            Nickname__c: 'Dean',
            Greeting__c: 'Dear Dean',
            Title: 'Dean of Students',
          },
        ],
        sourceIds: ['003000000000001AAA'],
        fields: NAMES,
        methods: {},
        everything: true,
        texts: ['Alias__c', 'Sort_Name__c', 'Nickname__c', 'Greeting__c', 'Title'].map((name) => ({
          name,
          type: 'string',
          length: 80,
        })),
      });

      const first = String(row.FirstName);
      const last = String(row.LastName);
      expect(row.Alias__c).toBe(`${first}.${last}`);
      expect(row.Sort_Name__c).toBe(`${last}, ${first}`);
      expect(row.Nickname__c).toBe(first);
      // Beside a word that says someone it is the person's, whatever the word; in a title it stays.
      expect(row.Greeting__c).toBe(`Dear ${first}`);
      expect(row.Title).toBe('Dean of Students');
    });

    it('looks for the first name only beside the last name: a contact named Dean keeps "Dean of Students" as his title', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          {
            FirstName: 'Dean',
            LastName: 'Martinez',
            Title: 'Dean of Students',
            Reference__c: 'Dean Martinez',
          },
        ],
        sourceIds: ['003000000000001AAA'],
        fields: NAMES,
        methods: {},
        everything: true,
        texts: TEXTS,
      });

      expect(row.FirstName).not.toBe('Dean');
      expect(row.Title).toBe('Dean of Students');
      expect(row.Reference__c).toBe(`${String(row.FirstName)} ${String(row.LastName)}`);
    });

    it('leaves a short text as read where it holds the placeholder the record holds for a name: Inconnu, [not provided]', () => {
      for (const placeholder of ['Inconnu', 'Non renseigné', '[not provided]', '[[Unknown]]']) {
        const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
          objectApiName: 'Contact',
          records: [
            {
              FirstName: 'Ottoline',
              LastName: placeholder,
              Department: placeholder,
              Title: `Client ${placeholder.toLowerCase()}`,
            },
          ],
          sourceIds: ['003000000000001AAA'],
          fields: NAMES,
          methods: {},
          everything: true,
          texts: [...TEXTS, { name: 'Department', type: 'string', length: 80 }],
        });

        // The name itself is made up; the other fields keep the placeholder.
        expect(row.LastName, placeholder).not.toBe(placeholder);
        expect(row.Department, placeholder).toBe(placeholder);
        expect(row.Title, placeholder).toBe(`Client ${placeholder.toLowerCase()}`);
      }
    });

    it('redacts the short texts it is given in a row with no other field to mask, within their length', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Order__c',
        records: [{ Reference__c: 'Billing contact: jo@ab.fr', Code__c: 'A-1' }],
        sourceIds: ['a00000000000001AAA'],
        fields: [],
        methods: {},
        texts: [{ name: 'Reference__c', type: 'string', length: 25 }],
      });
      expect(row.Reference__c).toBe('Billing contact:');
      expect(row.Code__c).toBe('A-1');
    });

    it('names no short text in the mode standard, and in everything each text no rule names', () => {
      const graph: ForgeGraph = {
        nodes: [
          {
            objectApiName: 'Contact',
            recordCount: 1,
            fieldCount: 9,
            status: 'idle',
            progress: 0,
            included: true,
            // Discovery named the e-mail backup; the user took it out of the selection.
            piiFields: ['FirstName', 'LastName', 'Backup_Email__c', 'Classified__c'],
            anonymizeFields: ['FirstName', 'LastName', 'Classified__c'],
            orgClassified: {
              Classified__c: { complianceGroups: ['GDPR'], classification: 'PII' },
            },
            level: 0,
            successCount: 0,
            failureCount: 0,
            errors: [],
            createableFieldCount: 9,
            estimatedSizeMB: 0,
            estimatedApiCalls: 1,
            batchStrategy: 'auto',
          },
        ],
        edges: [],
        totalRecords: 1,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      };
      const described = [
        { name: 'Id', type: 'id', createable: false, updateable: false },
        { name: 'FirstName', type: 'string', length: 40, createable: true },
        { name: 'LastName', type: 'string', length: 80, createable: true },
        { name: 'Backup_Email__c', type: 'string', length: 80, createable: true },
        { name: 'Classified__c', type: 'string', length: 80, createable: true },
        { name: 'Reference__c', type: 'string', length: 255, createable: true },
        { name: 'Title', type: 'string', length: 128, createable: true },
        { name: 'Legacy_Key__c', type: 'string', length: 20, createable: true, externalId: true },
        { name: 'Badge__c', type: 'string', length: 20, createable: true, unique: true },
        { name: 'Level__c', type: 'picklist', createable: true },
        { name: 'Full_Label__c', type: 'string', createable: false, calculated: true },
        { name: 'Stamped__c', type: 'string', createable: false, updateable: false },
        { name: 'Description', type: 'textarea', createable: true },
      ];

      expect(runAnonymization(true, graph, {}, () => [])?.shortTextsOf).toBeUndefined();
      const everything = runAnonymization(true, graph, {}, () => [], 'everything');
      expect(everything?.shortTextsOf?.('Contact', described, { Reference__c: 'Ref__c' })).toEqual([
        { name: 'Ref__c', type: 'string', length: 255 },
        { name: 'Title', type: 'string', length: 128 },
      ]);
      // A field the target holds unique, under the name it is written by, is none.
      expect(
        everything
          ?.shortTextsOf?.('Contact', described, { Reference__c: 'Ref__c' }, [
            { name: 'Ref__c', type: 'string', unique: true },
          ])
          .map((field) => field.name),
      ).toEqual(['Title']);
      // The keys it leaves out, of either org, are listed apart: an External
      // ID, a field held unique, and none a rule names or nobody writes.
      expect(runAnonymization(true, graph, {}, () => [])?.keyTextsOf).toBeUndefined();
      expect(
        everything?.keyTextsOf?.('Contact', described, { Reference__c: 'Ref__c' }, [
          { name: 'Ref__c', type: 'string', unique: true },
        ]),
      ).toEqual([
        { name: 'Ref__c', type: 'string', length: 255 },
        { name: 'Legacy_Key__c', type: 'string', length: 20 },
        { name: 'Badge__c', type: 'string', length: 20 },
      ]);
    });

    it('reads what the detector names on an object read from outside the graph, once', () => {
      const graph: ForgeGraph = {
        nodes: [],
        edges: [],
        totalRecords: 0,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      };
      let asked = 0;
      const detected = (fields: PIIFieldInfo[]): string[] => {
        asked += 1;
        return fields.filter((f) => f.name === 'Tax_Ref__c').map((f) => f.name);
      };
      const shortTexts = runAnonymization(true, graph, {}, detected, 'everything')?.shortTextsOf;
      const described = [
        { name: 'Tax_Ref__c', type: 'string', createable: true },
        { name: 'Name', type: 'string', createable: true },
        { name: 'Site', type: 'string', createable: true },
      ];

      // `Name` of an account is its company's: the mode names it.
      expect(shortTexts?.('Account', described).map((f) => f.name)).toEqual(['Site']);
      expect(shortTexts?.('Account', described).map((f) => f.name)).toEqual(['Site']);
      expect(asked).toBe(1);
    });

    it('reads a short text for the name, the email and the phone the run wrote over, never for a code or a city of the address', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          {
            FirstName: 'Ottoline',
            LastName: 'Quenneville',
            MailingCity: 'Nice',
            MailingStateCode: 'OR',
            MailingCountryCode: 'IT',
            OtherStateCode: 'IN',
            OtherCountryCode: 'DE',
            Department: 'IT',
            Title: 'VP in charge of sales or marketing',
            Division__c: 'Directeur de la communication',
            Greeting__c: 'Nice to meet you',
            Region__c: 'IT',
            Reference__c: 'Ottoline Quenneville',
          },
        ],
        sourceIds: ['003000000000001AAA'],
        fields: [
          ...NAMES,
          { name: 'MailingCity', type: 'string', length: 40 },
          { name: 'MailingStateCode', type: 'string', length: 10 },
          { name: 'MailingCountryCode', type: 'string', length: 10 },
          { name: 'OtherStateCode', type: 'string', length: 10 },
          { name: 'OtherCountryCode', type: 'string', length: 10 },
        ],
        methods: {},
        everything: true,
        texts: [
          { name: 'Department', type: 'string', length: 80 },
          { name: 'Title', type: 'string', length: 128 },
          { name: 'Division__c', type: 'string', length: 80 },
          { name: 'Greeting__c', type: 'string', length: 80 },
          { name: 'Region__c', type: 'string', length: 2 },
          { name: 'Reference__c', type: 'string', length: 80 },
        ],
      });

      // The city took a made-up one, the codes were emptied: none is the record's in a short text.
      expect(row.MailingCity).not.toBe('Nice');
      expect(row.MailingCountryCode).toBeNull();
      expect(row.Department).toBe('IT');
      expect(row.Title).toBe('VP in charge of sales or marketing');
      expect(row.Division__c).toBe('Directeur de la communication');
      expect(row.Greeting__c).toBe('Nice to meet you');
      expect(row.Region__c).toBe('IT');
      // The record's name is, as the run wrote it.
      expect(row.Reference__c).toBe(`${String(row.FirstName)} ${String(row.LastName)}`);
    });

    it('writes a made-up name where an email was sent from a person, as in the name a web form supplied', () => {
      const anonymizer = new ForgeAnonymizer(undefined, 'run-key');
      const [row] = anonymizer.anonymize({
        objectApiName: 'EmailMessage',
        records: [{ FromName: 'Ottoline Quenneville', SuppliedName: 'Ottoline Quenneville' }],
        sourceIds: ['02s000000000001AAA'],
        fields: [
          { name: 'FromName', type: 'string', length: 1000 },
          { name: 'SuppliedName', type: 'string', length: 80 },
        ],
        methods: {},
        everything: true,
      });

      // Emptied, the message lost who wrote it; it takes the method of a name.
      expect(row.FromName).not.toBeNull();
      expect(row.FromName).not.toBe('Ottoline Quenneville');
      expect(String(row.FromName)).toMatch(/^fake_[0-9a-f]{8}$/);
      expect(String(row.SuppliedName)).toMatch(/^fake_[0-9a-f]{8}$/);
      for (const name of ['FromName', 'AssistantName', 'PersonAssistantName']) {
        expect(anonymizer.categorizeField(name, 'string'), name).toBe('name');
      }
    });

    it('names the same sender the same on each email and case of theirs, whatever name each gave, and another another', () => {
      const anonymizer = new ForgeAnonymizer(undefined, 'run-key');
      const written = (
        objectApiName: string,
        [name, address]: [string, string],
        records: Record<string, unknown>[],
      ): unknown[] =>
        anonymizer
          .anonymize({
            objectApiName,
            records,
            sourceIds: records.map((_, n) => `02s00000000000${n}AAA`),
            fields: [
              { name: address, type: 'email', length: 255 },
              { name, type: 'string', length: 80 },
            ],
            methods: {},
            everything: true,
          })
          .map((row) => row[name]);

      const [first, again, another, none, noneEither] = written(
        'EmailMessage',
        ['FromName', 'FromAddress'],
        [
          { FromName: 'Zoe Bell', FromAddress: 'zoe.bell@mail.example' },
          // As the stage that makes the addresses unreachable leaves it.
          { FromName: 'Bell, Zoe', FromAddress: 'Zoe.Bell@mail.example.invalid' },
          { FromName: 'Zoe Bell', FromAddress: 'zoe@other.example' },
          { FromName: 'Zoe Bell', FromAddress: null },
          { FromName: 'Zoe Bell' },
        ],
      );
      expect(first).toMatch(/^fake_[0-9a-f]{8}$/);
      expect(again).toBe(first);
      expect(another).not.toBe(first);
      // With no address to say who wrote, each message keeps a name of its own.
      expect(new Set([first, another, none, noneEither]).size).toBe(4);

      const [onTheCase] = written(
        'Case',
        ['SuppliedName', 'SuppliedEmail'],
        [{ SuppliedName: 'Zoe Bell', SuppliedEmail: 'zoe.bell@mail.example' }],
      );
      expect(onTheCase).toBe(first);
    });

    it("writes a made-up name over a quote's names and an admin's, everything asked for, whatever else the field's name says", () => {
      const anonymizer = new ForgeAnonymizer(undefined, 'run-key');
      const held = {
        QuoteToName: 'Ottoline Quenneville',
        BillingName: 'Quenneville Marine',
        Spouse_Name__c: 'Ottoline Quenneville',
        Full_Name__c: 'Ottoline Quenneville',
        // The number of a contact by its name, where no digit is one to replace.
        Phone_First_Name__c: 'Ottoline',
        // The holder's name, no number of a card.
        Card_Holder_Name__c: 'Ottoline Quenneville',
        Mobile_Home__Street__s: '4 quai de la Loire',
      };
      const request = {
        objectApiName: 'Quote',
        records: [held],
        sourceIds: ['0Q0000000000001AAA'],
        fields: Object.keys(held).map((name) => ({ name, type: 'string', length: 255 })),
        methods: {},
      };

      const [everything] = anonymizer.anonymize({ ...request, everything: true });
      for (const name of Object.keys(held)) {
        expect(String(everything[name]), name).toMatch(/^fake_[0-9a-f]{8}$/);
      }
      // In the mode standard, a field its reader selected keeps the method it had.
      const [standard] = anonymizer.anonymize(request);
      expect(standard).toMatchObject({ QuoteToName: null, Spouse_Name__c: null });
    });

    it('looks for a name an admin keeps whole in the texts of its record', () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [
          {
            Spouse_Name__c: 'Ottoline Quenneville',
            Description: 'Ottoline Quenneville answers for him.',
            Title: 'c/o Ottoline Quenneville',
          },
        ],
        sourceIds: ['003000000000001AAA'],
        fields: [
          { name: 'Spouse_Name__c', type: 'string', length: 80 },
          { name: 'Description', type: 'textarea', length: 32000 },
        ],
        methods: {},
        everything: true,
        texts: [{ name: 'Title', type: 'string', length: 128 }],
      });

      expect(row.Description).toBe(`${String(row.Spouse_Name__c)} answers for him.`);
      expect(row.Title).toBe(`c/o ${String(row.Spouse_Name__c)}`);
    });

    it('empties a birthdate in another language, a date or a text, and leaves the date beside it', () => {
      const held = {
        Geburtsdatum__c: '1984-02-09',
        Fecha_Nacimiento__c: '1984-02-09',
        Data_Nascimento__c: '09/02/1984',
      };
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [{ ...held, Startdatum__c: '2025-05-06' }],
        sourceIds: ['003000000000001AAA'],
        fields: [
          { name: 'Geburtsdatum__c', type: 'date' },
          { name: 'Fecha_Nacimiento__c', type: 'date' },
          { name: 'Data_Nascimento__c', type: 'string', length: 20 },
        ],
        // Whatever the method of its category.
        methods: { other: 'fake' },
        everything: true,
      });

      expect(row).toEqual({
        Geburtsdatum__c: null,
        Fecha_Nacimiento__c: null,
        Data_Nascimento__c: null,
        Startdatum__c: '2025-05-06',
      });
    });

    it("empties a website and a company's numbers whatever the method, and makes up the name it trades under", () => {
      const held = {
        Name: 'Quenneville Marine',
        Tradestyle: 'Quenneville',
        Website: 'https://www.quenneville.example',
        TickerSymbol: 'QNVL',
        DunsNumber: '123456789',
      };
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Account',
        records: [{ ...held, Contract_Url__c: 'https://files.example/42' }],
        sourceIds: ['001000000000001AAA'],
        fields: [
          { name: 'Name', type: 'string', length: 255 },
          { name: 'Tradestyle', type: 'string', length: 255 },
          { name: 'Website', type: 'url', length: 255 },
          { name: 'TickerSymbol', type: 'string', length: 20 },
          { name: 'DunsNumber', type: 'string', length: 9 },
        ],
        methods: { other: 'fake' },
        everything: true,
      });

      expect(row).toMatchObject({
        Website: null,
        TickerSymbol: null,
        DunsNumber: null,
        Contract_Url__c: 'https://files.example/42',
      });
      expect(String(row.Tradestyle)).toMatch(/^fake_[0-9a-f]{8}$/);
      expect(row.Name).not.toBe(held.Name);
    });

    it('makes up a birthdate, a website or a country the org requires, where an empty one had the record refused', () => {
      const held = {
        Birth_Date__c: '1984-02-09',
        Born_At__c: '1984-02-09T04:00:00.000Z',
        Website: 'https://www.quenneville.example',
        MailingCountry: 'France',
        MailingStateCode: 'OR',
      };
      const request = {
        objectApiName: 'Contact',
        records: [held, { ...held, Website: 'https://other.example', Birth_Date__c: null }],
        sourceIds: ['003000000000001AAA', '003000000000002AAA'],
        fields: [
          { name: 'Birth_Date__c', type: 'date', required: true as const },
          { name: 'Born_At__c', type: 'datetime', required: true as const },
          { name: 'Website', type: 'url', length: 255, required: true as const },
          { name: 'MailingCountry', type: 'string', length: 80, required: true as const },
          { name: 'MailingStateCode', type: 'picklist', length: 10, required: true as const },
        ],
        methods: {},
      };

      const rows = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        ...request,
        everything: true,
      });
      expect(rows[0]).toMatchObject({
        Birth_Date__c: '1970-01-01',
        Born_At__c: '1970-01-01T00:00:00.000Z',
        // Held to the org's own list, which nothing said here: no made-up one is on it.
        MailingStateCode: null,
      });
      expect(String(rows[0].Website)).toMatch(/^https:\/\/example\.invalid\/[0-9a-f]{8}$/);
      expect(String(rows[0].MailingCountry)).toMatch(/^fake_[0-9a-f]{8}$/);
      expect(rows[1].Website).not.toBe(rows[0].Website);
      // What the source holds empty stays so.
      expect(rows[1].Birth_Date__c).toBeNull();
    });

    it('makes up in the mode standard too what the org requires, a picklist from its own list, and empties the rest', () => {
      const fields = [
        { name: 'Birthdate', type: 'date', required: true as const },
        { name: 'Gender__c', type: 'picklist', required: true as const },
        { name: 'Marital_Status__c', type: 'picklist' },
        { name: 'Wedding_Date__c', type: 'date' },
      ];
      const held = {
        Birthdate: '1984-02-09',
        Gender__c: 'Male',
        Marital_Status__c: 'Married',
        Wedding_Date__c: '2010-06-12',
      };

      const rows = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [held, { ...held, Birthdate: null, Gender__c: null }],
        sourceIds: ['003000000000001AAA', '003000000000002AAA'],
        fields,
        methods: {},
        choiceOf: (_row, field) => (field === 'Gender__c' ? 'Undisclosed' : undefined),
      });

      expect(rows).toEqual([
        {
          Birthdate: '1970-01-01',
          Gender__c: 'Undisclosed',
          Marital_Status__c: null,
          Wedding_Date__c: null,
        },
        // What the source holds empty stays so.
        { Birthdate: null, Gender__c: null, Marital_Status__c: null, Wedding_Date__c: null },
      ]);
    });

    it("gives a country or a state picklist of an admin's, emptied when everything is anonymized, a value of its list where the org requires it", () => {
      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        objectApiName: 'Contact',
        records: [{ Home_Country__c: 'France', Home_State__c: 'Lorraine' }],
        sourceIds: ['003000000000001AAA'],
        fields: [
          { name: 'Home_Country__c', type: 'picklist', required: true },
          { name: 'Home_State__c', type: 'picklist' },
        ],
        methods: {},
        everything: true,
        choiceOf: () => 'Spain',
      });
      expect(row).toEqual({ Home_Country__c: 'Spain', Home_State__c: null });
    });

    it('replaces in the texts of a record the web address it empties there, and no other link', () => {
      const request = {
        objectApiName: 'Account',
        records: [
          {
            Name: 'Quenneville Marine',
            Website: 'https://www.quenneville.example/',
            LinkedIn__c: 'linkedin.com/company/quenneville',
            Reference__c: 'quenneville.example, https://shop.quenneville.example',
            Description: 'On www.linkedin.com/company/quenneville and http://quenneville.example.',
          },
        ],
        sourceIds: ['001000000000001AAA'],
        fields: [
          { name: 'Name', type: 'string', length: 255 },
          { name: 'Website', type: 'url', length: 255 },
          { name: 'LinkedIn__c', type: 'url', length: 255 },
          { name: 'Description', type: 'textarea', length: 32_000 },
        ],
        texts: [{ name: 'Reference__c', type: 'string', length: 255 }],
        methods: {},
      };

      const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
        ...request,
        everything: true,
      });
      expect(row).toMatchObject({
        Website: null,
        LinkedIn__c: null,
        Reference__c: '[REDACTED], https://shop.quenneville.example',
        Description: 'On [REDACTED] and [REDACTED].',
      });
    });

    it('empties a suffix, which is no name to make up', () => {
      const anonymizer = new ForgeAnonymizer(undefined, 'run-key');
      const [row] = anonymizer.anonymize({
        objectApiName: 'Contact',
        records: [{ Suffix: 'Jr.' }],
        sourceIds: ['003000000000001AAA'],
        fields: [{ name: 'Suffix', type: 'string', length: 40 }],
        methods: {},
        everything: true,
      });

      expect(anonymizer.categorizeField('Suffix', 'string')).not.toBe('name');
      expect(row.Suffix).not.toBe('Jr.');
      expect(String(row.Suffix)).not.toMatch(/^fake_/);
    });

    it('says what it reads short texts for, what it does not recognize there, and what finds it', () => {
      const SHORT_TEXTS_LINE = shortTextsLine(false, false);
      expect(SHORT_TEXTS_LINE).toMatch(/^anonymize, mode everything: /);
      expect(SHORT_TEXTS_LINE).toContain(
        'an IBAN, a card or a social security number whose check holds, a phone number after its ' +
          "country code, in a country's groups or after a word such as Tel, and the record's name",
      );
      // What is not proven is not promised: a number of any other kind stays.
      expect(SHORT_TEXTS_LINE).toContain('any other code or number stays as read');
      expect(SHORT_TEXTS_LINE).not.toContain('a number, an identifier');
      expect(SHORT_TEXTS_LINE).toContain(
        'the full name of the people the clone copies or its records point at, their last name ' +
          'after a title such as Mrs, the first or last name alone of those its record points at, ' +
          'and the company it is tied to; the name of someone it does not copy and none of its ' +
          'records points at stays',
      );
      // Where a first name is replaced, the line says.
      expect(SHORT_TEXTS_LINE).toContain(
        "the record's name, email or phone, each replaced where it stands, a first or a middle " +
          'name beside another of its names, alone in the field, or with a capital where it is no ' +
          'common word;',
      );
      expect(SHORT_TEXTS_LINE).toContain('--verify --values');
    });

    it('says of a clone of whole tables that the names of records it does not copy are looked for too', () => {
      const line = shortTextsLine(true, false);
      expect(line).toContain(
        'the full name of the people it reads in the source, those of records it does not copy ' +
          'included, their last name after a title such as Mrs, the first or last name alone of ' +
          'those its record points at, and the company it is tied to; a name it does not read stays: --verify --values',
      );
      expect(line).not.toContain('someone it does not copy stays');
      // The rest is the same of both.
      expect(line.split('Every text')[0]).toBe(shortTextsLine(false, false).split('Every text')[0]);
    });

    it('says of a clone that keeps the owners by name that those of users stay', () => {
      for (const ofWholeTables of [true, false]) {
        expect(shortTextsLine(ofWholeTables, true)).toBe(
          `${shortTextsLine(ofWholeTables, false)}; the names of users stay in the texts, those its ` +
            'records point at included, as the run keeps the same owners: --owners me has them ' +
            'replaced, each record then going to the user who runs it',
        );
      }
    });
  });
});
