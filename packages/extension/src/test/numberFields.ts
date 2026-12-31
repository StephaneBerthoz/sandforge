/**
 * An object whose Number fields hold a person's numbers, beside others whose
 * names are made of the same words and count, cost or refer to something: what
 * every engine that anonymizes everything is given, so that each replaces the
 * same fields and leaves the same ones.
 */

/** A field of numbers, as a describe gives it, and what a record holds in it. */
export interface NumberField {
  name: string;
  type: 'double' | 'int' | 'currency' | 'percent' | 'string';
  precision: number;
  scale: number;
  nillable: boolean;
  createable: boolean;
  updateable: boolean;
  calculated: boolean;
  autoNumber?: boolean;
  unique?: boolean;
  externalId?: boolean;
  length?: number;
  value: number | string;
}

/** A Number field of eighteen digits, as Setup makes one when nobody changes it. */
export function numberField(
  name: string,
  value: number | string,
  other: Partial<NumberField> = {},
): NumberField {
  return {
    name,
    type: 'double',
    precision: 18,
    scale: 0,
    nillable: true,
    createable: true,
    updateable: true,
    calculated: false,
    value,
    ...other,
  };
}

/**
 * The phone numbers a record holds as numbers: with a country code, and
 * without one nor its 0. Some under a word that counts or measures elsewhere,
 * and says here whose phone it is, or when it rings.
 */
export const PHONE_NUMBERS: readonly NumberField[] = [
  numberField('Mobile__c', 33_612_345_678),
  numberField('Telephone__c', 612_345_678, { precision: 10 }),
  numberField('Portable__c', 33_698_765_432),
  numberField('WhatsApp__c', 4_915_112_345_678),
  numberField('After_Hours_Phone__c', 33_612_345_101),
  numberField('Business_Hours_Phone__c', 33_612_345_102),
  numberField('Subscription_Contact_Phone__c', 33_612_345_103),
  numberField('Users_Phone__c', 33_612_345_104),
  numberField('Brand_Manager_Phone__c', 33_612_345_105),
  numberField('Level_2_Phone__c', 33_612_345_106),
  // Named in Spanish, Portuguese, German, Italian and Dutch.
  numberField('Telefono__c', 34_612_345_107),
  numberField('Celular_Cliente__c', 5_511_912_345_678),
  numberField('Handynummer__c', 4_915_112_345_108),
  numberField('Cellulare_Privato__c', 393_331_234_109),
  numberField('Mobiel_Nummer__c', 31_612_345_110),
];

/** The numbers that identify the person or their account, some under such a word too. */
export const IDENTITY_NUMBERS: readonly NumberField[] = [
  numberField('NIR__c', 185_077_512_345_678),
  numberField('Numero_Securite_Sociale__c', 2_850_775_123_456, { precision: 13 }),
  numberField('Passport_Number__c', 123_456_789, { precision: 9 }),
  numberField('National_Id__c', 880_123_456_789),
  numberField('Card_Number__c', 4_111_111_111_111_111, { precision: 16 }),
  numberField('Compte_Bancaire__c', 12_345_678_901),
  numberField('Plan_Member_SSN__c', 219_099_991),
  numberField('Data_Subject_SSN__c', 219_099_992),
  numberField('Plan_Holder_Passport__c', 219_099_993),
  numberField('Expense_Card_Number__c', 4_111_111_111_111_112, { precision: 16 }),
  numberField('CPF__c', 52_998_224_725, { precision: 11 }),
  numberField('Steuernummer__c', 21_815_081_508, { precision: 13 }),
];

/** Every Number field that holds a person's number. */
export const PERSONAL_NUMBERS: readonly NumberField[] = [...PHONE_NUMBERS, ...IDENTITY_NUMBERS];

/** Fields that look like them and hold a count, an amount or the reference of a thing. */
export const LOOK_ALIKES: readonly NumberField[] = [
  numberField('Phone_Count__c', 123_456_781),
  numberField('Number_Of_Calls__c', 123_456_782),
  numberField('Mobile_Usage__c', 123_456_783),
  numberField('Telephone_Minutes__c', 123_456_784),
  numberField('Nb_Portables__c', 123_456_785),
  numberField('Mobile_Cost__c', 1234.5, { precision: 16, scale: 2 }),
  numberField('Card_Limit__c', 123_456_786),
  numberField('Card_Balance__c', 1_234_567.25, { precision: 16, scale: 2 }),
  numberField('Passport_Fee__c', 123_456_787),
  numberField('Account_Balance__c', 123_456_788),
  numberField('Order_Number__c', 123_456_701),
  numberField('Invoice_Number__c', 123_456_702),
  numberField('Contract_Number__c', 123_456_703),
  numberField('Case_Number__c', 123_456_704),
  // Counted by the way it came, or by what it is, and nobody named before the word.
  numberField('Orders_Mobile__c', 123_456_711),
  numberField('Leads_Mobile__c', 123_456_712),
  numberField('Visitors_Mobile__c', 123_456_713),
  numberField('Devices_Mobile__c', 123_456_714),
  numberField('Lignes_Mobile__c', 123_456_715),
  numberField('Contrats_Mobile__c', 123_456_716),
  numberField('Ventes_Portable__c', 123_456_717),
  numberField('Stock_Portable__c', 123_456_718),
  numberField('Battery_Cell__c', 123_456_719),
  numberField('Pedidos_Movil__c', 123_456_720),
  numberField('Bestellungen_Handy__c', 123_456_721),
  numberField('Numero_De_Celulares__c', 123_456_722),
  numberField('Consumo_Movil__c', 123_456_723),
  numberField('Handy_Tip__c', 123_456_724),
  numberField('Auftragsnummer__c', 123_456_725),
  // Two decimals say an amount.
  numberField('Securite_Sociale__c', 1234.56, { precision: 16, scale: 2 }),
  // An amount and a percentage hold nobody's number, whatever their name.
  numberField('Mobile_Number__c', 123_456_705, { type: 'currency', precision: 18, scale: 0 }),
  numberField('Telephone_2__c', 12, { type: 'percent' }),
];

/** Fields the org computes or numbers itself, which no write sets. */
export const COMPUTED_NUMBERS: readonly NumberField[] = [
  // A formula, and a roll-up of the records below.
  numberField('Phone_Number_2__c', 33_612_345_679, {
    createable: false,
    updateable: false,
    calculated: true,
  }),
  numberField('Mobile_Bis__c', 33_612_345_680, {
    createable: false,
    updateable: false,
    calculated: true,
  }),
  numberField('Case_Number_2__c', 'C-00012', {
    type: 'string',
    length: 30,
    precision: 0,
    createable: false,
    updateable: false,
    autoNumber: true,
  }),
];

/** What a record holds in `fields`, by name. */
export function rowOf(fields: readonly NumberField[]): Record<string, number | string> {
  return Object.fromEntries(fields.map(({ name, value }) => [name, value]));
}

/**
 * Whether a phone number held as a number rings nobody: `+33 6 39 98` and four
 * digits, kept for fiction, or `+34 3` and eleven, which no country gives.
 */
export function isFictional(value: unknown): boolean {
  return typeof value === 'number' && /^(?:(?:33)?63998\d{4}|343\d{11})$/.test(String(value));
}
