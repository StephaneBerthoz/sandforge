/**
 * Texts that hold a number or an address of someone, and texts next door that
 * hold none: one table for the unit tests of the redaction, for what
 * verifies it, and for each engine that writes a copy (`companyTexts.test.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

/** What a text becomes, a phone and an address made up written `{phone}` and `{email}`. */
export interface TextThatGoes {
  says: string;
  /** What it becomes in a field of one line, and in a long text. */
  becomes: string;
  /** What it becomes in a long text, where the two are not one. */
  inALongText?: string;
}

const goes = (says: string, becomes: string, inALongText?: string): TextThatGoes => ({
  says,
  becomes,
  ...(inALongText === undefined ? {} : { inALongText }),
});

/** Numbers and addresses the text names, or that prove what they are. */
export const TEXTS_THAT_GO: Readonly<Record<string, readonly TextThatGoes[]>> = {
  'a social security number a word names': [
    goes('SSN 219456789', 'SSN [SSN]'),
    goes('SSN: 219456789', 'SSN: [SSN]'),
    goes('Social security number: 219456789', 'Social security number: [SSN]'),
    goes('SSN: 219/45/6789', 'SSN: [SSN]'),
    goes('219\u201345\u20136789', '[SSN]'),
    goes('Her SSN (US) is 219 45 6789.', 'Her SSN (US) is [SSN].'),
    goes('{"customerSsn":"219456789","qty":3}', '{"customerSsn":"[SSN]","qty":3}'),
    goes('customer_ssn=219456789', 'customer_ssn=[SSN]'),
    goes('NIR 1850578006084', 'NIR [SSN]'),
    goes(
      'N\u00b0 de s\u00e9curit\u00e9 sociale : 1.85.05.78.006.084',
      'N\u00b0 de s\u00e9curit\u00e9 sociale : [SSN]',
    ),
    goes('Sozialversicherungsnummer: 65 180539 W 007', 'Sozialversicherungsnummer: [SSN]'),
    goes('AHV-Nr. 756.1234.5678.97', 'AHV-Nr. [SSN]'),
    goes('Seguridad social: 28 12345678 40', 'Seguridad social: [SSN]'),
    goes('PIS 120.12345.67-8', 'PIS [SSN]'),
    goes('NINO: QQ123456C', 'NINO: [SSN]'),
    goes('National insurance no. QQ 12 34 56 C', 'National insurance no. [SSN]'),
    goes('SIN 046 454 286', 'SIN [SSN]'),
    goes(
      '\u30de\u30a4\u30ca\u30f3\u30d0\u30fc\uff1a1234 5678 9012',
      '\u30de\u30a4\u30ca\u30f3\u30d0\u30fc\uff1a[SSN]',
    ),
  ],
  'a bank account however it is typed': [
    goes('RIB : 20041 01005 0500013M026 06', 'RIB : [ACCOUNT NUMBER]'),
    goes('RIB : 20041010050500013M02606', 'RIB : [ACCOUNT NUMBER]'),
    goes('Le RIB est 30006 00001 12345678901 89, merci.', 'Le RIB est [ACCOUNT NUMBER], merci.'),
    goes('Virement sur 20041 01005 0500013M026 06', 'Virement sur [ACCOUNT NUMBER]'),
    goes('IBAN FR14 20041 01005 0500013M026 06', 'IBAN [IBAN]'),
    goes('iban fr1420041010050500013m02606', 'iban [IBAN]'),
    goes('Compte fr14 2004 1010 0505 0001 3m02 606.', 'Compte [IBAN].'),
    goes('IBANFR1420041010050500013M02606', 'IBAN[IBAN]'),
    goes('IBAN: FR14-2004-1010-0505-0001-3M02-606', 'IBAN: [IBAN]'),
    goes('{"text":"Virement\\nFR1420041010050500013M02606"}', '{"text":"Virement\\n[IBAN]"}'),
    // A figure wrong, or the last ones left out: the word says what it is.
    goes('IBAN FR76 3000 6000 0112 3456 7890 180', 'IBAN [IBAN]'),
    goes('IBAN: 2004 1010 0505 0001 3M02 606, merci', 'IBAN: [IBAN], merci'),
    goes('IBAN gb29 nwbk 6016 1331 9268 19 on file', 'IBAN [IBAN] on file'),
  ],
  'an email address whatever sign its first part holds': [
    goes("Write to jean-baptiste.o'rourke@web.example.", 'Write to {email}.'),
    goes('Write to jean.o\u2019rourke@web.example.', 'Write to {email}.'),
    goes('r.kesselring_web.example#EXT#@tenant.example', '{email}'),
    goes('Return-Path: <bounce+r.kesselring=web.example@bounce.example>', 'Return-Path: <{email}>'),
    goes('Sent to rkesselring@\nweb.example today', 'Sent to {email} today'),
    goes(
      'Sent to rkesselring\n@web.example? No: r.kesselring\n@web.example',
      'Sent to rkesselring\n@web.example? No: {email}',
    ),
    goes('Sent to r.kesselring@web .example today', 'Sent to {email} today'),
    goes('{r.kesselring,j.doe}@web.example', '{email}, {email}'),
    goes('r.kesselring@[10.0.0.1]', '{email}'),
    goes('"zelmirande quorvath"@web.example', '{email}'),
    goes("L'adresse d'anne@web.example", "L'adresse d'{email}"),
    goes('\u9023\u7d61\u5148jane@web.example\u307e\u3067', '\u9023\u7d61\u5148{email}\u307e\u3067'),
    goes('user_email=jane.me@web.example', 'user_email={email}'),
    goes('jane.doe@web.example.pdf', '{email}.pdf'),
  ],
};

/** Texts next door: each comes out letter for letter, of one line or long. */
export const TEXTS_LEFT: Readonly<Record<string, readonly string[]>> = {
  'beside a social security number': [
    'Order 219456789, serial 219/45/6789',
    'Case 00219456 opened, invoice 219456789',
    'Ticket 219456789: the SSN is missing',
    'SSN not given, build 219456789',
    'SSN 2027',
    'SSN checked on 2026-12-31',
    'Envase sin 123456789 unidades',
    'National insurance certificate, page 12',
    'Part 756-1234, NIR of 12.5 %',
  ],
  'beside a bank account': [
    'Part GC5060KW2B77810X4, serial FR14-2004-1010',
    'IBAN sent on 12/03/2026 10:30, page 12 of 40',
    'RIB n\u00b0 12 received, RIB missing',
    'Open at20 hours a day for each of the 24 teams',
    'Lot 2004A 01005 0500013M026 07',
    'Tariff DE12 for 2026, SE45 for 2027, page 3 of 4',
  ],
  'that have the shape of an email address': [
    '<img src="https://cdn.acme.example/logo@2x.png" alt="logo@3x.webp">',
    '<img src="cid:image001.png@01DC9F14.AF5110FF">',
    'Content-ID: <image001.png@01DC9F14.AF511022>',
    '<img src="cid:logo@acme.example">',
    'https://teams.microsoft.com/l/channel/19%3aabcdef0123456789%40thread.tacv2/General?groupId=1',
    'Thread 19:meeting_Zm9v@thread.v2, 19:uni01_abc@thread.skype',
    'https://cdn.jsdelivr.net/npm/vue@3.min.js',
    'npm i chart@4.4.0-beta.rc react@18.2.0',
    '{"user":"@acme.example","b":["x","@acme.example"]}',
    'Follow us\n@acme.example, 3@5 EUR, a@b',
  ],
};

/** A made-up phone and a made-up address of any engine, each as the table writes it. */
export const asTheTableWrites = (text: string): string =>
  text
    .replace(/\+?(?:33|0)?63998\d{4}/g, '{phone}')
    .replace(/[\w.-]+@example\.invalid/g, '{email}');
