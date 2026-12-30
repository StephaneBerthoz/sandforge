import { describe, it, expect } from 'vitest';
import {
  PIIDetector,
  contactPointOf,
  isPersonNameField,
  personalFieldsByApiName,
} from './PIIDetector';
import type { FieldDescribe } from './PIIDetector';
import { realDescribe } from '../../test/realDescribes.js';
import realDescribesIndex from '../../test/describes/index.json';

function field(
  apiName: string,
  label: string,
  type: string = 'string',
  length?: number,
): FieldDescribe {
  return { apiName, label, type, length };
}

describe('PIIDetector', () => {
  describe('detectPII — name pattern detection', () => {
    it('should detect Email field by API name', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [field('Email', 'Email Address')]);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].fieldApiName).toBe('Email');
      expect(result.piiFields[0].classification).toBe('PII');
      expect(result.piiFields[0].detectionMethod).toBe('name_pattern');
    });

    it('should detect Phone and MobilePhone fields', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('Phone', 'Phone Number'),
        field('MobilePhone', 'Mobile Phone'),
      ]);

      expect(result.piiFields).toHaveLength(2);
      expect(result.piiFields.every((f) => f.classification === 'PII')).toBe(true);
    });

    it('should detect PersonEmail field', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Account', [field('PersonEmail', 'Person Email')]);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].classification).toBe('PII');
    });

    it('should detect street address fields (MailingStreet, BillingStreet)', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('MailingStreet', 'Mailing Street'),
        field('BillingStreet', 'Billing Street'),
      ]);

      expect(result.piiFields).toHaveLength(2);
      expect(result.piiFields.every((f) => f.classification === 'PII')).toBe(true);
    });

    it('names the street of a lead, the field Street, as it names a mailing street, and no field that only holds the word', () => {
      const detector = new PIIDetector();
      const named = (fields: FieldDescribe[]): string[] =>
        detector.detectPII('Lead', fields).piiFields.map((f) => f.fieldApiName);

      // Copied as read while a contact's mailing street was replaced: a lead's
      // address has no prefix, and no pattern named its street.
      expect(named([field('Street', 'Street', 'textarea', 255)])).toEqual(['Street']);
      expect(personalFieldsByApiName(detector, [{ name: 'Street', type: 'textarea' }])).toEqual([
        'Street',
      ]);
      expect(
        named([
          field('City', 'City'),
          field('Street__c', 'Street'),
          field('Street_Count__c', 'Street', 'string'),
          field('Street_Lights__c', 'Street lights', 'textarea'),
          field('OtherStreet', 'Other Street', 'textarea'),
          field('ShippingStreet', 'Shipping Street', 'textarea'),
          field('ns__Street__c', 'Street', 'textarea'),
          field('Street', 'Street', 'picklist'),
        ]),
      ).toEqual([]);
    });

    it('should detect SSN and SocialSecurityNumber fields', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('SSN__c', 'SSN'),
        field('SocialSecurityNumber__c', 'Social Security Number'),
      ]);

      expect(result.piiFields).toHaveLength(2);
      expect(result.piiFields.every((f) => f.confidence >= 0.99)).toBe(true);
    });

    it('should detect Birthdate and DateOfBirth fields', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('Birthdate', 'Birthdate'),
        field('DateOfBirth__c', 'Date of Birth'),
      ]);

      expect(result.piiFields).toHaveLength(2);
      expect(result.piiFields.every((f) => f.classification === 'PII')).toBe(true);
    });

    it('should detect NationalId field', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [field('NationalId__c', 'National ID')]);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].classification).toBe('PII');
    });

    it('should detect CreditCardNumber field as PCI', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Payment__c', [
        field('CreditCardNumber__c', 'Credit Card Number'),
      ]);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].classification).toBe('PCI');
    });

    it('names a card number, what authenticates a card and its expiry, by API name or label, English or French', () => {
      const cases: Array<[string, string, string, string]> = [
        ['Card_Number__c', 'Card_Number__c', 'string', 'credit_card_number'],
        ['CardNumber__c', 'Ref', 'string', 'credit_card_number'],
        ['CC_Number__c', 'CC Number', 'string', 'credit_card_number'],
        ['PAN__c', 'PAN', 'string', 'credit_card_number'],
        ['Ref__c', 'Numéro de carte bancaire', 'string', 'credit_card_number'],
        ['CVV__c', 'CVV', 'string', 'credit_card_security'],
        ['CVV2__c', 'Code', 'double', 'credit_card_security'],
        ['Card_CVC__c', 'Card_CVC__c', 'encryptedstring', 'credit_card_security'],
        ['Card_Security_Code__c', 'Code', 'string', 'credit_card_security'],
        ['Card_PIN__c', 'PIN', 'string', 'credit_card_security'],
        ['Ref__c', 'Cryptogramme visuel', 'string', 'credit_card_security'],
        ['Mag_Stripe_Data__c', 'Data', 'textarea', 'credit_card_security'],
        ['Card_Expiration_Date__c', 'Card_Expiration_Date__c', 'date', 'credit_card_expiry'],
        ['Card_Expiry_Year__c', 'Year', 'picklist', 'credit_card_expiry'],
        ['Credit_Card_Exp__c', 'Exp', 'string', 'credit_card_expiry'],
        ['Ref__c', "Date d'expiration de la carte", 'string', 'credit_card_expiry'],
      ];
      const detector = new PIIDetector();
      for (const [apiName, label, type, pattern] of cases) {
        const { piiFields } = detector.detectPII('Payment__c', [field(apiName, label, type)]);
        expect(piiFields, `${apiName} "${label}"`).toEqual([
          expect.objectContaining({ classification: 'PCI', pattern }),
        ]);
      }
    });

    it('takes no other card for a payment one, nor a word that only looks like one', () => {
      const fields = [
        field('Loyalty_Card_Number__c', 'Loyalty Card Number'),
        field('Gift_Card_Expiry__c', 'Gift Card Expiry', 'date'),
        field('Identity_Card_Expiration__c', 'Identity Card Expiration', 'date'),
        field('Card_Type__c', 'Card Type', 'picklist'),
        field('Card_Expired__c', 'Card Expired', 'boolean'),
        field('Scorecard_Number__c', 'Scorecard Number'),
        field('Pan_Size__c', 'Pan Size'),
        field('Pinned__c', 'Pinned'),
        field('Expiration_Date__c', 'Expiration Date', 'date'),
        field('Security_Code__c', 'Security Code'),
        field('Track__c', 'Track'),
      ];
      const detector = new PIIDetector();
      expect(detector.detectPII('Payment__c', fields).piiFields).toEqual([]);
    });

    it('names no external id or unique field by a card number, as a write may match on it', () => {
      const key = { ...field('Card_Number__c', 'Card Number'), externalId: true };
      const detector = new PIIDetector();
      expect(detector.detectPII('Payment__c', [key]).piiFields).toEqual([]);
    });

    it('should detect IBAN and BankAccount fields as PCI', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Payment__c', [
        field('IBAN__c', 'IBAN'),
        field('BankAccount__c', 'Bank Account'),
      ]);

      expect(result.piiFields).toHaveLength(2);
      expect(result.piiFields.every((f) => f.classification === 'PCI')).toBe(true);
    });

    it('should detect medical/health fields as PHI', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Patient__c', [
        field('MedicalHistory__c', 'Medical History'),
        field('Diagnosis__c', 'Diagnosis Code'),
      ]);

      expect(result.piiFields).toHaveLength(2);
      expect(result.piiFields.every((f) => f.classification === 'PHI')).toBe(true);
    });
  });

  describe('detectPII — a person’s name', () => {
    it('flags the first, middle and last names of a contact as personal data', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('FirstName', 'First Name'),
        field('MiddleName', 'Middle Name'),
        field('LastName', 'Last Name'),
      ]);

      expect(result.piiFields.map((f) => f.fieldApiName)).toEqual([
        'FirstName',
        'MiddleName',
        'LastName',
      ]);
      expect(
        result.piiFields.every(
          (f) =>
            f.classification === 'PII' &&
            f.detectionMethod === 'name_pattern' &&
            f.pattern === 'person_name',
        ),
      ).toBe(true);
    });

    it('flags names from the API name alone, as Forge passes it for the label', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Lead', [
        field('FirstName', 'FirstName'),
        field('LastName', 'LastName'),
        field('FirstNameLocal', 'FirstNameLocal'),
        field('SuppliedName', 'SuppliedName'),
      ]);

      expect(result.piiFields.map((f) => f.fieldApiName)).toEqual([
        'FirstName',
        'LastName',
        'FirstNameLocal',
        'SuppliedName',
      ]);
    });

    it('flags custom name fields, by API name or by label', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Applicant__c', [
        field('Last_Name__c', 'Nom'),
        field('Contact_First_Name__c', 'Prénom'),
        field('Field7__c', 'Surname'),
        field('Field8__c', 'Maiden Name', 'textarea'),
      ]);

      expect(result.piiFields.map((f) => f.fieldApiName)).toEqual([
        'Last_Name__c',
        'Contact_First_Name__c',
        'Field7__c',
        'Field8__c',
      ]);
    });

    it('leaves the record’s own name, a lookup and the composed full name alone', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('Name', 'Full Name'),
        field('AccountId', 'Account Name', 'reference'),
        field('ReportsToId', 'Reports To', 'reference'),
        field('Product_Family_Name__c', 'Product Family Name'),
        field('ClassName__c', 'Class Name'),
      ]);

      expect(result.piiFields).toEqual([]);
    });

    it('leaves a field named like a name whose type cannot hold one', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('Last_Name_Changed__c', 'Last Name Changed', 'boolean'),
        field('First_Name_Source__c', 'First Name Source', 'picklist'),
      ]);

      expect(result.piiFields).toEqual([]);
    });
  });

  describe('detectPII — what a field says a person is', () => {
    /** The classification the detector gives each field, by API name. */
    function classified(fields: FieldDescribe[]): Record<string, string> {
      return Object.fromEntries(
        new PIIDetector()
          .detectPII('Contact', fields)
          .piiFields.map((f) => [f.fieldApiName, f.classification]),
      );
    }

    it('flags gender, pronouns, sex, marital status and nationality, by API name in any case', () => {
      expect(
        classified([
          field('GenderIdentity', 'Gender Identity', 'picklist'),
          field('Pronouns', 'Pronouns', 'picklist'),
          field('Sex__c', 'Sex', 'picklist'),
          field('MaritalStatus__c', 'Marital Status', 'picklist'),
          field('Marital_Status__pc', 'Status', 'picklist'),
          field('ns__Nationality__c', 'Country', 'picklist'),
          field('Citizenship__c', 'Passport country', 'picklist'),
        ]),
      ).toEqual({
        GenderIdentity: 'PII',
        Pronouns: 'PII',
        Sex__c: 'PII',
        MaritalStatus__c: 'PII',
        Marital_Status__pc: 'PII',
        ns__Nationality__c: 'PII',
        Citizenship__c: 'PII',
      });
    });

    it('flags them by a label too, English or French', () => {
      expect(
        classified([
          field('Field_1__c', 'Gender', 'picklist'),
          field('Field_2__c', 'Sexe', 'picklist'),
          field('Field_3__c', 'Situation familiale', 'picklist'),
          field('Field_4__c', 'Nationalité', 'picklist'),
          field('Field_5__c', 'Religion', 'picklist'),
          field('Field_6__c', 'Orientation sexuelle', 'picklist'),
          field('Field_7__c', 'Appartenance syndicale', 'checkbox'),
        ]),
      ).toEqual({
        Field_1__c: 'PII',
        Field_2__c: 'PII',
        Field_3__c: 'PII',
        Field_4__c: 'PII',
        Field_5__c: 'Confidential',
        Field_6__c: 'Confidential',
        Field_7__c: 'Confidential',
      });
    });

    it('flags a salutation, which says the gender it was chosen for, by API name or a French label', () => {
      expect(
        classified([
          field('Salutation', 'Salutation', 'picklist'),
          field('Salutation__c', 'Civility', 'picklist'),
          field('Field_8__c', 'Civilité', 'picklist'),
          field('Title', 'Title', 'string'),
        ]),
      ).toEqual({
        Salutation: 'PII',
        Salutation__c: 'PII',
        Field_8__c: 'PII',
      });
    });

    it("keeps the GDPR's special categories apart as sensitive, and a disability as health data", () => {
      expect(
        classified([
          field('Ethnicity__c', 'Ethnicity', 'picklist'),
          field('Race__c', 'Race', 'picklist'),
          field('Religion__c', 'Religion', 'picklist'),
          field('SexualOrientation__c', 'Sexual Orientation', 'picklist'),
          field('Political_Opinion__c', 'Political Opinion', 'picklist'),
          field('TradeUnionMember__c', 'Trade Union Member', 'checkbox'),
          field('Disability__c', 'Disability', 'picklist'),
        ]),
      ).toEqual({
        Ethnicity__c: 'Confidential',
        Race__c: 'Confidential',
        Religion__c: 'Confidential',
        SexualOrientation__c: 'Confidential',
        Political_Opinion__c: 'Confidential',
        TradeUnionMember__c: 'Confidential',
        Disability__c: 'PHI',
      });
    });

    it('leaves the words that mean something else as often, and words that only hold one', () => {
      expect(
        classified([
          field('Status', 'Status', 'picklist'),
          field('Origin', 'Case Origin', 'picklist'),
          field('CleanStatus', 'Clean Status', 'picklist'),
          field('Genre__c', 'Genre', 'picklist'),
          field('Unisex__c', 'Unisex', 'checkbox'),
          field('IsDisabled', 'Disabled', 'boolean'),
          field('Essex_Region__c', 'Essex Region', 'picklist'),
          field('Union__c', 'Union', 'string'),
          field('Trace_Id__c', 'Trace Id', 'string'),
        ]),
      ).toEqual({});
    });
  });

  describe('detectPII — the words of an API name, given for the label as Forge, Sync and a replay give it', () => {
    /** The fields named, read from their API names and types alone. */
    function namedByApiName(
      fields: Array<{ name: string; type: string; externalId?: boolean; unique?: boolean }>,
    ): string[] {
      return personalFieldsByApiName(new PIIDetector(), fields);
    }

    it.each([
      ['Customer_SSN__c', 'string'],
      ['Passport_Number__c', 'string'],
      ['Client_IBAN__c', 'string'],
      ['National_Id_Number__c', 'string'],
      ['Bank_Account_Number__c', 'string'],
      ['Birth_Date__c', 'date'],
      ['Contact_Date_Of_Birth__c', 'date'],
      ['Medical_Notes__c', 'textarea'],
      ['Drivers_License_Number__c', 'string'],
      ['Credit_Card_Holder__c', 'encryptedstring'],
      ['PersonMailingStreet', 'textarea'],
      ['CustomerFirstName__c', 'string'],
      ['Prenom__c', 'string'],
      ['Nom_de_famille__c', 'string'],
      ['Nom_de_naissance__c', 'string'],
      ['Vorname__c', 'string'],
      ['Nachname__c', 'string'],
      ['Apellido__c', 'string'],
      ['Segundo_Apellido__c', 'string'],
      ['Sobrenome__c', 'string'],
      ['Given_Name__c', 'string'],
      ['Voornaam__c', 'string'],
      ['Achternaam__c', 'string'],
      ['Voornaam_Achternaam__c', 'string'],
      ['NIR__c', 'string'],
      ['Numero_Securite_Sociale__c', 'string'],
      // A last or a first name, in the words each language has for it alone.
      ['Pr_nom__c', 'string'],
      ['Cognome__c', 'string'],
      ['Cognome_Cliente__c', 'string'],
      ['Primer_Nombre__c', 'string'],
      ['Nombre_De_Pila__c', 'string'],
      ['Primeiro_Nome__c', 'string'],
      ['Prenome__c', 'string'],
      ['Familienname__c', 'string'],
      ['Geburtsname__c', 'string'],
      ['Familienaam__c', 'string'],
      // A birth, whatever the type it is written in.
      ['Date_Naissance__c', 'date'],
      ['Date_De_Naissance_Du_Conjoint__c', 'date'],
      ['Geburtsdatum__c', 'date'],
      ['Geburtstag_Kind_1__c', 'date'],
      ['Fecha_De_Nacimiento__c', 'string'],
      ['Fecha_Nac__c', 'date'],
      ['Data_De_Nascimento__c', 'date'],
      ['Data_Di_Nascita__c', 'date'],
      ['Geboortedatum__c', 'date'],
      ['Seinengappi__c', 'date'],
      // The number of a person or of their papers.
      ['DNI__c', 'string'],
      ['NIE_Conyuge__c', 'string'],
      ['CPF__c', 'string'],
      ['Steuernummer__c', 'string'],
      ['Codice_Fiscale__c', 'encryptedstring'],
      ['Numero_Passeport__c', 'string'],
      ['Reisepassnummer__c', 'string'],
      ['BSN__c', 'string'],
    ])('names %s, of type %s, by a word of its API name', (name, type) => {
      expect(namedByApiName([{ name, type }])).toEqual([name]);
    });

    it.each([
      // "nombre" is a count in French, and "nom", "nome" and "nombre" alone
      // are the record's own name as often as a person's.
      ['Nombre_Enfants__c', 'double'],
      ['Nombre__c', 'string'],
      ['Nom__c', 'string'],
      ['Nome__c', 'string'],
      // A picklist, a checkbox or a number holds no such value, whatever its name says.
      ['Address_Type__c', 'picklist'],
      ['Last_Name_Changed__c', 'boolean'],
      ['Passport_Verified__c', 'boolean'],
      ['IBAN_Country__c', 'picklist'],
      ['NIR_Provided__c', 'boolean'],
      ['Health_Score__c', 'double'],
      ['Birth_Date_Known__c', 'boolean'],
      // The names an external key is usually given hold no word of personal data.
      ['External_Id__c', 'string'],
      ['Legacy_Id__c', 'string'],
      ['ERP_Customer_Number__c', 'string'],
      ['Source_System_Key__c', 'string'],
      ['Product_Family_Name__c', 'string'],
      // The same words in another language, or a thing of the same name.
      ['Dossier_CPF__c', 'string'],
      ['Nie_Kontaktiert__c', 'string'],
      ['Steuersatz__c', 'string'],
      ['Codice_Cliente__c', 'string'],
      ['Tipo_Documento_Identidad__c', 'string'],
      ['Pais_Pasaporte__c', 'string'],
      ['Statut_Passeport__c', 'string'],
      ['DNI_Verificado__c', 'boolean'],
      ['CPF__c', 'double'],
      ['Date_Naissance_Verifiee_Le__c', 'date'],
      ['Fecha_Nacimiento_Validada__c', 'date'],
      ['Geburtsort__c', 'string'],
      ['Fecha_Nacional__c', 'date'],
      ['Nombre_Producto__c', 'string'],
      ['NIF__c', 'string'],
      ['RG__c', 'string'],
    ])('leaves %s, of type %s', (name, type) => {
      expect(namedByApiName([{ name, type }])).toEqual([]);
    });

    it('takes a "name" for the half of someone\u2019s that the field beside it does not hold, in each language', () => {
      const text = (name: string) => ({ name, type: 'string' });
      const read = (...names: string[]) => namedByApiName(names.map(text));
      for (const [half, other] of [
        ['Nombre__c', 'Apellidos__c'],
        ['Nombre__c', 'Apellido_Paterno__c'],
        ['Nombre_Contacto__c', 'Primer_Apellido_Contacto__c'],
        ['Nome__c', 'Sobrenome__c'],
        ['Nome__c', 'Cognome__c'],
        ['Nom__c', 'Prenom__c'],
        ['Nom_Beneficiaire__c', 'Prenom_Beneficiaire__c'],
        ['Name__c', 'Vorname__c'],
        ['Naam__c', 'Voornaam__c'],
        ['acme__Nom__c', 'acme__Prenom__c'],
      ]) {
        expect(read(half, other), half).toEqual([half, other]);
      }
      expect(read('Sei__c', 'Mei__c')).toEqual(['Sei__c', 'Mei__c']);
      // Another thing's name, the record's own, and a name with no half beside it.
      expect(read('Nombre_Producto__c', 'Apellido__c')).toEqual(['Apellido__c']);
      expect(read('Name', 'Vorname__c')).toEqual(['Vorname__c']);
      expect(read('Nom__c', 'Prenom_Contact__c')).toEqual(['Prenom_Contact__c']);
      expect(read('Nom__c', 'Nombre__c', 'Mei__c')).toEqual([]);
      // Nor a count, nor a key a write may match on.
      expect(namedByApiName([{ name: 'Nombre__c', type: 'double' }, text('Apellido__c')])).toEqual([
        'Apellido__c',
      ]);
      expect(namedByApiName([{ ...text('Nom__c'), unique: true }, text('Prenom__c')])).toEqual([
        'Prenom__c',
      ]);
    });

    it('takes for someone\u2019s a NIF beside their name and an RG beside their CPF, which are a company\u2019s or nothing alone', () => {
      const text = (name: string) => ({ name, type: 'string' });
      const read = (...names: string[]) => namedByApiName(names.map(text));
      expect(read('LastName', 'NIF__c')).toEqual(['LastName', 'NIF__c']);
      expect(read('NIF_Cliente__c', 'Apellidos_Cliente__c')).toHaveLength(2);
      expect(read('Name', 'NIF__c', 'Website')).toEqual([]);
      expect(read('CPF__c', 'RG__c')).toEqual(['CPF__c', 'RG__c']);
      expect(read('CPF__c', 'RG_Region__c')).toEqual(['CPF__c']);
    });

    it('does not name an external id or a unique field by the words of its name, as a write may match on it', () => {
      expect(
        namedByApiName([
          { name: 'Customer_SSN__c', type: 'string', externalId: true },
          { name: 'Passport_Number__c', type: 'string', unique: true },
          { name: 'Customer_NIR__c', type: 'string', externalId: true, unique: true },
          { name: 'Client_IBAN__c', type: 'string', unique: false },
        ]),
      ).toEqual(['Client_IBAN__c']);
    });

    it('names no external id or unique field by a name in another language or a French social security number, whole name or label', () => {
      const keys = [
        { name: 'NIR__c', type: 'string', externalId: true },
        { name: 'NIR__c', type: 'string', unique: true },
        { name: 'Contact_Prenom__c', type: 'string', externalId: true },
        { name: 'Contact_Prenom__c', type: 'string', unique: true },
        { name: 'Nom_de_famille__c', type: 'string', unique: true },
        { name: 'DNI__c', type: 'string', externalId: true },
        { name: 'Codice_Fiscale__c', type: 'string', unique: true },
        { name: 'Cognome__c', type: 'string', externalId: true },
      ];
      for (const key of keys) expect(namedByApiName([key])).toEqual([]);
      expect(
        new PIIDetector()
          .detectPII('Contact', [
            { ...field('Field_1__c', 'Prénom'), externalId: true },
            { ...field('Field_2__c', 'N° de sécurité sociale'), unique: true },
          ])
          .piiFields.map((f) => f.fieldApiName),
      ).toEqual([]);
      // The same fields, no key, are named.
      expect(
        namedByApiName([
          { name: 'NIR__c', type: 'string' },
          { name: 'Contact_Prenom__c', type: 'string' },
        ]),
      ).toEqual(['NIR__c', 'Contact_Prenom__c']);
    });

    it('still names an external id whose whole English API name says what it holds, as it always did', () => {
      expect(
        namedByApiName([
          { name: 'SSN__c', type: 'string', externalId: true },
          { name: 'Contact_First_Name__c', type: 'string', unique: true },
        ]),
      ).toEqual(['SSN__c', 'Contact_First_Name__c']);
    });

    it('reads the words of the API name beside a label that says nothing', () => {
      const result = new PIIDetector().detectPII('Contact', [
        field('Customer_SSN__c', 'Reference'),
        field('Apellido__c', 'Family'),
      ]);

      expect(result.piiFields.map((f) => [f.fieldApiName, f.classification, f.pattern])).toEqual([
        ['Customer_SSN__c', 'PII', 'ssn'],
        ['Apellido__c', 'PII', 'person_name'],
      ]);
    });

    it('names a first or last name in French, German, Spanish and Portuguese, and a French social security number, by a label', () => {
      const result = new PIIDetector().detectPII('Contact', [
        field('Field_1__c', 'Prénom'),
        field('Field_2__c', 'Nom de famille'),
        field('Field_3__c', 'Nom de naissance'),
        field('Field_4__c', 'Vorname'),
        field('Field_5__c', 'Nachname'),
        field('Field_6__c', 'Apellidos'),
        field('Field_7__c', 'Sobrenome'),
        field('Field_8__c', 'N° de sécurité sociale'),
        field('Field_9__c', 'NIR'),
        field('Field_10__c', 'Nom'),
        field('Field_11__c', 'Nome'),
        field('Field_12__c', 'Nombre'),
        field('Field_13__c', "Nombre d'enfants", 'double'),
        field('Field_14__c', 'Prénom du conseiller', 'picklist'),
        field('Field_15__c', 'Cognome'),
        field('Field_16__c', 'Número de DNI'),
        field('Field_17__c', 'Cédula de ciudadanía'),
        field('Field_18__c', 'Führerscheinnummer'),
        field('Field_19__c', 'Carta d’identità'),
        field('Field_20__c', 'Fecha de nacimiento', 'date'),
        field('Field_21__c', 'Dossier CPF'),
        field('Field_22__c', 'Noch nie kontaktiert'),
        field('Field_23__c', 'País del pasaporte'),
        field('Field_24__c', 'Catégorie du permis de conduire'),
        field('Field_25__c', 'Reisepass gültig bis'),
        field('Field_26__c', 'Tipo y número de documento de identidad'),
      ]);

      expect(result.piiFields.map((f) => [f.fieldApiName, f.pattern])).toEqual([
        ['Field_1__c', 'person_name'],
        ['Field_2__c', 'person_name'],
        ['Field_3__c', 'person_name'],
        ['Field_4__c', 'person_name'],
        ['Field_5__c', 'person_name'],
        ['Field_6__c', 'person_name'],
        ['Field_7__c', 'person_name'],
        ['Field_8__c', 'social_security_fr'],
        ['Field_9__c', 'social_security_fr'],
        ['Field_15__c', 'person_name'],
        ['Field_16__c', 'national_id'],
        ['Field_17__c', 'national_id'],
        ['Field_18__c', 'national_id'],
        ['Field_19__c', 'national_id'],
        ['Field_20__c', 'birthdate'],
        ['Field_26__c', 'national_id'],
      ]);
    });
  });

  describe('isPersonNameField', () => {
    it('reads an API name as the detector does', () => {
      expect(isPersonNameField('FirstName')).toBe(true);
      expect(isPersonNameField('Last_Name__c')).toBe(true);
      expect(isPersonNameField('SuppliedName')).toBe(true);
      expect(isPersonNameField('Name')).toBe(false);
      expect(isPersonNameField('AccountName__c')).toBe(false);
    });

    it('reads its words, and names in French, German, Spanish, Portuguese and Dutch, never "nom", "nome" or "nombre" alone', () => {
      expect(isPersonNameField('CustomerFirstName__c')).toBe(true);
      expect(isPersonNameField('Prenom__c')).toBe(true);
      expect(isPersonNameField('ContactPrenom__c')).toBe(true);
      expect(isPersonNameField('Nom_de_famille__c')).toBe(true);
      expect(isPersonNameField('NomDeNaissance__c')).toBe(true);
      expect(isPersonNameField('Vorname__c')).toBe(true);
      expect(isPersonNameField('Kunde_Nachname__c')).toBe(true);
      expect(isPersonNameField('Apellidos__c')).toBe(true);
      expect(isPersonNameField('Sobrenome__c')).toBe(true);
      expect(isPersonNameField('Given_Name__c')).toBe(true);
      expect(isPersonNameField('GivenNames__c')).toBe(true);
      expect(isPersonNameField('Voornaam__c')).toBe(true);
      expect(isPersonNameField('Klant_Achternaam__c')).toBe(true);
      expect(isPersonNameField('Forgiven_Name__c')).toBe(false);
      expect(isPersonNameField('Naam__c')).toBe(false);
      expect(isPersonNameField('Nom__c')).toBe(false);
      expect(isPersonNameField('Nome__c')).toBe(false);
      expect(isPersonNameField('Nombre__c')).toBe(false);
      expect(isPersonNameField('Nombre_Enfants__c')).toBe(false);
      expect(isPersonNameField('Product_Family_Name__c')).toBe(false);
    });
  });

  describe('contactPointOf', () => {
    it('says an email or a phone field holds one by its type, whatever its name', () => {
      expect(contactPointOf('Backup__c', 'email')).toBe('email');
      expect(contactPointOf('Fax', 'phone')).toBe('phone');
    });

    it('reads a text field’s API name word by word, underscores and capitals alike', () => {
      expect(contactPointOf('Notification_Email__c', 'string')).toBe('email');
      expect(contactPointOf('SMS_Number__c', 'string')).toBe('phone');
      expect(contactPointOf('SuppliedPhone', 'string')).toBe('phone');
      expect(contactPointOf('ns__SMSNumber__c', 'string')).toBe('phone');
      expect(contactPointOf('E_Mail__c', 'string')).toBe('email');
      expect(contactPointOf('CC_Emails__c', 'textarea')).toBe('email');
      expect(contactPointOf('Workemail__c', 'string')).toBe('email');
      expect(contactPointOf('Telephone_Fixe__c', 'string')).toBe('phone');
      expect(contactPointOf('Encrypted_Mobile__c', 'encryptedstring')).toBe('phone');
      expect(contactPointOf('Notification_Email__pc', 'string')).toBe('email');
    });

    it('takes the recipients of an email message for the addresses they hold', () => {
      expect(contactPointOf('ToAddress', 'textarea')).toBe('email');
      expect(contactPointOf('CcAddress', 'textarea')).toBe('email');
      expect(contactPointOf('BccAddress', 'textarea')).toBe('email');
      expect(contactPointOf('RelationAddress', 'string')).toBe('email');
      // An address of the other kind is no recipient.
      expect(contactPointOf('Shipping_Address__c', 'textarea')).toBeUndefined();
    });

    it('takes the last word of the name that names one', () => {
      expect(contactPointOf('Email_Or_Phone__c', 'string')).toBe('phone');
      expect(contactPointOf('Phone_Or_Email__c', 'string')).toBe('email');
    });

    it('leaves a checkbox and a picklist named like one, and texts that only look like one', () => {
      expect(contactPointOf('Email_Opt_Out__c', 'boolean')).toBeUndefined();
      expect(contactPointOf('Phone_Type__c', 'picklist')).toBeUndefined();
      expect(contactPointOf('Preferred_Phone__c', 'combobox')).toBeUndefined();
      expect(contactPointOf('Mailing_Street__c', 'string')).toBeUndefined();
      expect(contactPointOf('Hotel_Name__c', 'string')).toBeUndefined();
      expect(contactPointOf('Mailbox_Size__c', 'string')).toBeUndefined();
      expect(contactPointOf('Description', 'textarea')).toBeUndefined();
    });

    it('names one standard field alone under a type that says otherwise, the copy of an email’s sender', () => {
      // A choice, a link or a lookup is copied as it is read: whichever holds
      // an address is one this function must name.
      const typed = new Set(['email', 'phone', 'string', 'textarea', 'encryptedstring']);
      const { objects } = realDescribesIndex;
      const named = objects.flatMap((object) =>
        Object.entries(realDescribe(object)?.fields ?? {})
          .filter(([name, [type]]) => !typed.has(type) && contactPointOf(name, type) !== undefined)
          .map(([name, [type]]) => `${object}.${name}: ${type}`),
      );

      expect(objects.length).toBeGreaterThan(70);
      expect(named).toEqual(['EmailMessage.ValidatedFromAddress: picklist']);
    });
  });

  describe('personalFieldsByApiName', () => {
    const fields = [
      { name: 'FirstName', type: 'string' },
      { name: 'Email', type: 'email' },
      { name: 'Notification_Email__c', type: 'string' },
      { name: 'SMS_Number__c', type: 'string' },
      { name: 'Email_Opt_Out__c', type: 'boolean' },
      { name: 'Phone_Type__c', type: 'picklist' },
      { name: 'Industry', type: 'picklist' },
    ];

    it('names the text fields an API name gives to an email address or a phone number', () => {
      expect(personalFieldsByApiName(new PIIDetector(), fields)).toEqual([
        'FirstName',
        'Email',
        'Notification_Email__c',
        'SMS_Number__c',
      ]);
    });

    it('leaves an opt-out out, whatever it is of, and names what is no refusal beside it', () => {
      // Unticked by a run that anonymizes, it would say the person agreed.
      const checkbox = (name: string, label?: string) => ({
        name,
        type: 'boolean',
        ...(label === undefined ? {} : { label }),
      });
      expect(
        personalFieldsByApiName(new PIIDetector(), [
          checkbox('Religion_Opt_Out__c'),
          checkbox('Opt_Out_Of_Ethnicity_Survey__c'),
          checkbox('Religion_Survey__c', 'Survey on religion: do not contact'),
          checkbox('Religious__c', 'Practises a religion'),
          checkbox('Disability__c'),
          { name: 'Religion_Opt_Out__c', type: 'picklist' },
        ]),
      ).toEqual(['Religious__c', 'Disability__c', 'Religion_Opt_Out__c']);
    });

    it('leaves out a lookup its name gives to a person or an address, and names a text of the same name', () => {
      const names = ['Patient__c', 'Address__c', 'Guardian_Email__c'];
      const of = (type: string): string[] =>
        personalFieldsByApiName(
          new PIIDetector(),
          names.map((name) => ({ name, type })),
        );
      // It holds the Id of a record, which is anonymized itself.
      expect(of('reference')).toEqual([]);
      expect(of('string')).toEqual(names);
    });

    it('names them where the detector, given the API name for the label, misses them', () => {
      // What Forge's discovery was handed: the label is the API name. The
      // detector reads the words of `Notification_Email__c`; no pattern of
      // its names a number for texts.
      const byTheDetector = new PIIDetector()
        .detectPII(
          'unknown',
          fields.map((f) => field(f.name, f.name, f.type)),
        )
        .piiFields.map((p) => p.fieldApiName);

      expect(byTheDetector).toContain('Notification_Email__c');
      expect(byTheDetector).not.toContain('SMS_Number__c');
    });
  });

  describe('detectPII — type analysis detection', () => {
    it('should detect field with email type', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Lead', [field('WorkEmail__c', 'Work Email', 'email')]);

      const pii = result.piiFields.find((f) => f.fieldApiName === 'WorkEmail__c');
      expect(pii).toBeDefined();
      expect(pii?.classification).toBe('PII');
    });

    it('should detect field with phone type', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Lead', [field('Fax', 'Fax Number', 'phone')]);

      const pii = result.piiFields.find((f) => f.fieldApiName === 'Fax');
      expect(pii).toBeDefined();
      expect(pii?.detectionMethod).toBe('type_analysis');
    });

    it('should not duplicate detection when name already matched', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [field('Email', 'Email', 'email')]);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].detectionMethod).toBe('name_pattern');
    });
  });

  describe('detectPII — content pattern detection', () => {
    it('should detect email addresses in sample data', () => {
      const detector = new PIIDetector();
      const fields = [field('CustomField__c', 'Custom Field')];
      const sampleData = [
        { CustomField__c: 'john@example.com' },
        { CustomField__c: 'jane@test.org' },
      ];

      const result = detector.detectPII('Account', fields, sampleData);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].classification).toBe('PII');
      expect(result.piiFields[0].detectionMethod).toBe('content_pattern');
    });

    it('should detect SSN patterns in sample data', () => {
      const detector = new PIIDetector();
      const fields = [field('TaxId__c', 'Tax ID')];
      const sampleData = [{ TaxId__c: '123-45-6789' }, { TaxId__c: '987-65-4321' }];

      const result = detector.detectPII('Contact', fields, sampleData);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].classification).toBe('PII');
      expect(result.piiFields[0].pattern).toBe('ssn_content');
    });

    it('should detect credit card patterns in sample data', () => {
      const detector = new PIIDetector();
      const fields = [field('PaymentRef__c', 'Payment Reference')];
      const sampleData = [{ PaymentRef__c: '4111-1111-1111-1111' }];

      const result = detector.detectPII('Order', fields, sampleData);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].classification).toBe('PCI');
    });

    it('should detect IBAN patterns in sample data', () => {
      const detector = new PIIDetector();
      const fields = [field('BankRef__c', 'Bank Reference')];
      const sampleData = [{ BankRef__c: 'DE89370400440532013000' }];

      const result = detector.detectPII('Account', fields, sampleData);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].classification).toBe('PCI');
    });

    it('takes no case subject for an IBAN, a part number or an id in it whatever its capitals and digits', () => {
      // Read on a scratch org: the subjects of its sample cases came out PCI,
      // and the masking proposed to hash them.
      const detector = new PIIDetector();
      const sampleData = [
        { Subject: 'Seeking guidance on electrical wiring installation for GC5060' },
        { Subject: 'Generator GC5060KW2B77810X4 overheating' },
        { Subject: 'Aemail00DB0000000KlV9Aemail' },
      ];

      const result = detector.detectPII('Case', [field('Subject', 'Subject')], sampleData);

      expect(result.piiFields).toEqual([]);
    });

    it('takes an IBAN written in groups of four, its check digits right', () => {
      const detector = new PIIDetector();
      const sampleData = [{ Notes__c: 'Refund to GB29 NWBK 6016 1331 9268 19 please' }];

      const result = detector.detectPII('Case', [field('Notes__c', 'Notes')], sampleData);

      expect(result.piiFields[0]).toMatchObject({ pattern: 'iban_content', classification: 'PCI' });
    });

    it('takes no sixteen digits that fail the check every card number carries for a card', () => {
      const detector = new PIIDetector();
      const sampleData = [{ Ref__c: '1234-5678-9012-3456' }];

      const result = detector.detectPII('Order', [field('Ref__c', 'Ref')], sampleData);

      expect(result.piiFields.map((f) => f.pattern)).not.toContain('credit_card_content');
    });

    it('says a value holds what a content pattern names only when its check holds', () => {
      const detector = new PIIDetector();

      expect(detector.contentMatches('iban_content', 'Pay to DE89370400440532013000')).toBe(true);
      expect(detector.contentMatches('iban_content', 'Generator GC5060KW2B77810X4')).toBe(false);
      expect(detector.contentMatches('iban_content', 'Pay to DE89370400440532013001')).toBe(false);
      expect(detector.contentMatches('credit_card_content', '4111 1111 1111 1111')).toBe(true);
      expect(detector.contentMatches('credit_card_content', '4111 1111 1111 1112')).toBe(false);
      expect(detector.contentMatches('email_content', 'a.b@mail.test')).toBe(true);
      // The digits of another script, read by their value: the checks hold for them.
      expect(detector.contentMatches('phone_content', 'هاتف ٠٥٠ ١٢٣ ٤٥٦٧')).toBe(true);
      expect(detector.contentMatches('phone_content', '٣ عقود في ١٢/٠٥/٢٠٢٦')).toBe(false);
      expect(detector.contentMatches('credit_card_content', '٤١١١ ١١١١ ١١١١ ١١١١')).toBe(true);
      expect(detector.contentMatches('credit_card_content', '٤١١١ ١١١١ ١١١١ ١١١٢')).toBe(false);
      expect(detector.contentMatches('ssn_content', '１２３-４５-６７８９')).toBe(true);
    });

    it('should skip content detection for already detected fields', () => {
      const detector = new PIIDetector();
      const fields = [field('Email', 'Email Address')];
      const sampleData = [{ Email: 'test@example.com' }];

      const result = detector.detectPII('Contact', fields, sampleData);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].detectionMethod).toBe('name_pattern');
    });

    it('should not flag fields with non-matching content', () => {
      const detector = new PIIDetector();
      const fields = [field('Description__c', 'Description')];
      const sampleData = [
        { Description__c: 'This is a regular description' },
        { Description__c: 'Nothing sensitive here' },
      ];

      const result = detector.detectPII('Account', fields, sampleData);

      expect(result.piiFields).toHaveLength(0);
    });

    it('should handle null and non-string sample values gracefully', () => {
      const detector = new PIIDetector();
      const fields = [field('Amount__c', 'Amount')];
      const sampleData = [{ Amount__c: null }, { Amount__c: 12345 }, { Amount__c: undefined }];

      const result = detector.detectPII('Order', fields, sampleData);

      expect(result.piiFields).toHaveLength(0);
    });
  });

  describe('detectPII — risk level computation', () => {
    it('should return risk level "none" when no PII fields detected', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Account', [
        field('Name', 'Account Name'),
        field('Industry', 'Industry'),
      ]);

      expect(result.riskLevel).toBe('none');
      expect(result.piiFields).toHaveLength(0);
    });

    it('should return risk level "low" for 1-2 PII fields', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('Email', 'Email'),
        field('Name', 'Name'),
      ]);

      expect(result.riskLevel).toBe('low');
    });

    it('should return risk level "medium" for 3-5 PII fields', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('Email', 'Email'),
        field('Phone', 'Phone'),
        field('Birthdate', 'Birthdate'),
      ]);

      expect(result.riskLevel).toBe('medium');
    });

    it('should return risk level "high" for 6-10 PII fields', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('Email', 'Email'),
        field('Phone', 'Phone'),
        field('MobilePhone', 'Mobile Phone'),
        field('Birthdate', 'Birthdate'),
        field('MailingStreet', 'Mailing Street'),
        field('SSN__c', 'SSN'),
      ]);

      expect(result.riskLevel).toBe('high');
    });

    it('should return risk level "critical" for > 10 PII fields', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Contact', [
        field('Email', 'Email'),
        field('Phone', 'Phone'),
        field('MobilePhone', 'Mobile'),
        field('Birthdate', 'Birthdate'),
        field('MailingStreet', 'Mailing Street'),
        field('BillingStreet', 'Billing Street'),
        field('SSN__c', 'SSN'),
        field('NationalId__c', 'National ID'),
        field('PersonEmail', 'Person Email'),
        field('CreditCardNumber__c', 'Credit Card'),
        field('IBAN__c', 'IBAN'),
      ]);

      expect(result.riskLevel).toBe('critical');
    });
  });

  describe('detectPII — result structure', () => {
    it('should include objectName and totalFields in result', () => {
      const detector = new PIIDetector();
      const fields = [
        field('Name', 'Name'),
        field('Email', 'Email'),
        field('Industry', 'Industry'),
      ];
      const result = detector.detectPII('Contact', fields);

      expect(result.objectName).toBe('Contact');
      expect(result.totalFields).toBe(3);
    });

    it('should handle empty fields array', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('EmptyObject', []);

      expect(result.totalFields).toBe(0);
      expect(result.piiFields).toHaveLength(0);
      expect(result.riskLevel).toBe('none');
    });

    it('should strip __c suffix for pattern matching on custom fields', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Custom__c', [field('SSN__c', 'Social Security Number')]);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].fieldApiName).toBe('SSN__c');
    });

    it('reads a contact field as a person account shows it, __pc, as it reads it on the contact', () => {
      const detector = new PIIDetector();
      const named = (candidate: FieldDescribe): string | undefined =>
        detector.detectPII('Account', [candidate]).piiFields[0]?.pattern;
      const key = { unique: true, externalId: true };
      const asShown: Array<[name: string, type: string, facts?: Partial<FieldDescribe>]> = [
        ['SSN', 'double'],
        ['SSN', 'string', key],
        ['Passport', 'string', key],
        ['IBAN', 'string', key],
        ['IBAN', 'encryptedstring', { externalId: true }],
        ['Birthdate', 'date', key],
      ];
      for (const [name, type, facts] of asShown) {
        const shown = named({ ...field(`${name}__pc`, 'Reference', type), ...facts });
        expect(shown, `${name}__pc ${type}`).toBeDefined();
        expect(shown).toBe(named({ ...field(`${name}__c`, 'Reference', type), ...facts }));
      }

      // What only looks like one is left there as it is on the contact.
      const lookAlikes: Array<[name: string, type: string, facts?: Partial<FieldDescribe>]> = [
        ['Assn', 'string', key],
        ['Passport_Verified', 'boolean'],
        ['Passport_Office_Region', 'picklist'],
        ['Iban_Checked_On', 'date'],
        ['Lesson_Count', 'double'],
        ['Partner_Reference', 'string', key],
      ];
      for (const [name, type, facts] of lookAlikes) {
        for (const suffix of ['__c', '__pc']) {
          const read = named({ ...field(`${name}${suffix}`, 'Reference', type), ...facts });
          expect(read, `${name}${suffix}`).toBeUndefined();
        }
      }
    });
  });

  describe('getPatterns', () => {
    it('should return content detection patterns', () => {
      const detector = new PIIDetector();
      const patterns = detector.getPatterns();

      expect(patterns['email_content']).toBeInstanceOf(RegExp);
      expect(patterns['phone_content']).toBeInstanceOf(RegExp);
      expect(patterns['ssn_content']).toBeInstanceOf(RegExp);
      expect(patterns['credit_card_content']).toBeInstanceOf(RegExp);
      expect(patterns['iban_content']).toBeInstanceOf(RegExp);
    });

    it('should return patterns that match expected content', () => {
      const detector = new PIIDetector();
      const patterns = detector.getPatterns();

      expect(patterns['email_content'].test('user@example.com')).toBe(true);
      expect(patterns['ssn_content'].test('123-45-6789')).toBe(true);
      expect(patterns['credit_card_content'].test('4111 1111 1111 1111')).toBe(true);
      expect(patterns['iban_content'].test('DE89370400440532013000')).toBe(true);
    });
  });

  describe('detectPII — label-based detection', () => {
    it('should detect PII by field label when API name does not match', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Custom__c', [field('CustField1__c', 'Email Address')]);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].classification).toBe('PII');
    });
  });

  describe('detectPII — confidence values', () => {
    it('should adjust content detection confidence based on match ratio', () => {
      const detector = new PIIDetector();
      const fields = [field('Data__c', 'Data')];
      const sampleData = [
        { Data__c: 'user@test.com' },
        { Data__c: 'not an email' },
        { Data__c: 'also not' },
        { Data__c: 'nope' },
      ];

      const result = detector.detectPII('Obj', fields, sampleData);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].confidence).toBeLessThan(0.9);
    });

    it('should give full confidence when all sample data matches', () => {
      const detector = new PIIDetector();
      const fields = [field('Data__c', 'Data')];
      const sampleData = [{ Data__c: 'user@test.com' }, { Data__c: 'admin@example.org' }];

      const result = detector.detectPII('Obj', fields, sampleData);

      expect(result.piiFields).toHaveLength(1);
      expect(result.piiFields[0].confidence).toBe(0.9);
    });
  });

  describe('detectPII — multiple classification types', () => {
    it('should correctly mix PII, PHI, and PCI classifications', () => {
      const detector = new PIIDetector();
      const result = detector.detectPII('Sensitive__c', [
        field('Email', 'Email'),
        field('CreditCardNumber__c', 'Credit Card'),
        field('MedicalHistory__c', 'Medical History'),
      ]);

      expect(result.piiFields).toHaveLength(3);

      const classifications = new Set(result.piiFields.map((f) => f.classification));
      expect(classifications.has('PII')).toBe(true);
      expect(classifications.has('PCI')).toBe(true);
      expect(classifications.has('PHI')).toBe(true);
    });
  });
});
