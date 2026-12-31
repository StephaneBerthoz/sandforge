/**
 * Texts that hold a number or an address of someone, and texts next door that
 * hold none: one table for the unit tests of the redaction, for what
 * verifies it, and for each engine that writes a copy (`companyTexts.test.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

/** What a text becomes: a phone made up is written `{phone}`, or `{digits}` without its `+`, and an address `{email}`. */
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
  'a number that says who someone is, after its word': [
    ...(
      [
        ['DNI ', '12345678Z'],
        ['DNI: ', '12.345.678-Z'],
        ['NIF ', '12345678-Z'],
        ['NIE ', 'X1234567L'],
        ['CURP ', 'QUVZ850501MDFRLL09'],
        ['RUT ', '12.345.678'],
        ['RUN ', '12.345.678-5'],
        ['Passport ', '12 345 678'],
        ['C\u00e9dula ', '1 234 567 890'],
        ['Passport: ', '212 555 0147'],
        ['Reisepass ', 'C4VK5JR7T'],
        ['Permis de conduire ', '821234567890'],
        ['RUT ', '12.345.678-5'],
        ['CUIL ', '20-12345678-9'],
        ['CPF ', '123.456.789-09'],
        ['codice fiscale ', 'RSSMRA85M01H501Z'],
        ['BSN ', '111444777'],
        ['PESEL ', '85050112345'],
        ['Personnummer ', '850501-1234'],
        ['NHS number ', '943 476 5919'],
        ['Aadhaar ', '1234 5678 9012'],
        ['Steuer-ID ', '12 345 678 901'],
        ['Num\u00e9ro fiscal : ', '30 23 217 600 053'],
        ['Personalausweis ', 'L01X00T47'],
        ["Carte d'identit\u00e9 n\u00b0 ", '880692310285'],
        ['Passport No: ', '12AB34567'],
        ['Passport ', 'AB 123456'],
        ['passeport ', '12AB34567'],
        ['Pasaporte: ', 'AAA123456'],
        ['Reisepass ', 'C01X00T47'],
        ['Passaporto ', 'YA1234567'],
        ['\u30d1\u30b9\u30dd\u30fc\u30c8\u756a\u53f7\uff1a', 'TK1234567'],
        ['passport_number=', '12AB34567'],
        ['Permis de conduire ', '123456789012'],
        ["Driver's license: ", 'D123-4567-8901'],
      ] as const
    ).map(([word, number]) => goes(`${word}${number}, he says`, `${word}[ID NUMBER], he says`)),
    // Written as no other number is: no word need say it.
    goes('Il cliente RSSMRA85M01H501Z chiama', 'Il cliente [ID NUMBER] chiama'),
  ],
  'a phone of eight or nine digits in a row after its word': [
    goes('Tel: 612345679', 'Tel: {phone}'),
    goes('Tlf. 612345679 (m\u00f3vil)', 'Tlf. {phone} (m\u00f3vil)'),
    goes('Tel: 501234567, fax 501234568', 'Tel: {phone}, fax {phone}'),
    goes('Tel 612345679 / 612345680', 'Tel {phone} / {phone}'),
    goes('**Phone:** 61234567', '**Phone:** {phone}'),
    goes('Mobile: 412345678', 'Mobile: {phone}'),
    goes('Tel\n612345679', 'Tel\n{phone}'),
    goes(
      '{"mobilePhone":"612345679","qty":612345679}',
      '{"mobilePhone":"{phone}","qty":612345679}',
    ),
    goes('customer_phone=612345679', 'customer_phone={phone}'),
    goes('<phone>612345679</phone>', '<phone>{phone}</phone>'),
    goes('<b>Tel</b> 612345679', '<b>Tel</b> {phone}'),
    goes('Tel 06/12/34/56/78', 'Tel {phone}'),
    goes(
      '\u304a\u96fb\u8a71\u756a\u53f7\u306f0612345678\u3067\u3059',
      '\u304a\u96fb\u8a71\u756a\u53f7\u306f{phone}\u3067\u3059',
    ),
    goes('Call 212-555-0147ext33 today', 'Call {phone} today'),
  ],
  'a phone beside a day': [
    goes('2026-12-31 06 12 34 56 78', '2026-12-31 {phone}'),
    goes('Le 12.05.26 06 12 34 56 78', 'Le 12.05.26 {phone}'),
    goes('Le 31.12.2026 14:30 06.12.34.56.78', 'Le 31.12.2026 14:30 {phone}'),
    goes('Rappel 14:30 06 12 34 56 78', 'Rappel 14:30 {phone}'),
    // Pairs that could be a day and an hour, after no word that says a day.
    goes('06 12 24 14 30', '{phone}'),
  ],
  'a number of someone in the body of a call, which still parses': [
    goes('{"ssn":219456789,"qty":3}', '{"ssn":0,"qty":3}'),
    goes('{"ref":4111111111111111}', '{"ref":0}'),
    goes('{"phone":612345678,"id":1}', '{"phone":{digits},"id":1}'),
    goes('{"phones":[2125550123,2125550124]}', '{"phones":[{digits},{digits}]}'),
    goes(
      '<title>Jane</title><text title="06 12 34 56 78">',
      '<title>Jane</title><text title="{phone}">',
    ),
    goes('NIR of Jane 1850578006084', 'NIR of Jane 1850578006084', 'NIR of Jane [SSN]'),
  ],
  'the phone of a call, under the key of who is called': [
    ...[
      '{"mobile":33612345678}',
      '{"mobilePhone":33612345678}',
      '{"from":33612345678,"to":33698765432}',
      '{"msisdn":33612345678}',
      '{"caller":2125550147,"callee":2125550148}',
      '{"recipient":33612345678,"sender":2125550147}',
      '{"contact":33612345678}',
      '{"subscriberNumber":33612345678}',
      '{"sms":33612345678}',
      '{"mobile":4915123456789}',
      '{"cell":12125550147,"gsm":61412345678}',
      '{"phonenumber":612345678,"mobileno":919876543210}',
      '{"phone2":2125550147,"tel1":33612345678}',
      '{"recipients":[33612345678,33698765432],"to":[2125550147]}',
      '{"phones":[{"type":"home","number":2125550147}]}',
      '{"number":33612345678,"user":447700900123}',
      '{"ani":2125550147,"dnis":2125550148}',
      String.raw`{\"msisdn\":33612345678}`,
    ].map((says) => goes(says, says.replace(/(?<=[:,[])\d{9,}/g, '{digits}'))),
    ...[
      '{"wa_id":"33612345678","qty":3}',
      '{"caller_id":"2125550147"}',
      '{"recipient_id":"33612345678"}',
      '<callerId>2125550147</callerId>',
      'caller_id=2125550147',
    ].map((says) => goes(says, says.replace(/\d{9,}/, '{phone}'))),
  ],
  // One line names no number by such a word, and leaves ten digits in a row.
  'a phone beside a word of an error, of a time or of a version': [
    ...[
      'Customer returned 2125550147 yesterday',
      'Call returned 2125550147',
      'SMS error: 33612345678 unreachable',
      'Erreur 33612345678 injoignable',
      'Exception: 2125550147 is not in service',
      'Contact: -2125550147',
      'SMS error: -33612345678',
      'Hotline (-2125550147)',
      'R\u00fcckruf unter 1512345678',
      'Bitte 1512345678 anrufen',
      'Client 1512345678 malade',
      'Reach him at 1512345678',
      '#12 612 345 678 called',
    ].map((says) => goes(says, says, says.replace(/\d[\d ]+\d/, '{phone}'))),
    ...['Office 212.555.0147', 'Version 212.555.0147', 'Ein 06 12 34 56 78'].map((says) =>
      goes(says, says.replace(/\d.*/, '{phone}')),
    ),
    goes('T06.12.34.56.78', 'T{phone}'),
    goes('Portable M06-12-34-56-78', 'Portable M{phone}'),
    goes('Teams 44.20.7946.0958', 'Teams 44.20.7946.0958', 'Teams {phone}'),
    goes('33.0.6.12.34.56.78', '33.0.6.12.34.56.78', '{phone}'),
  ],
  // One line reads there the groups of a national number alone.
  'a phone after a word of a code or of a company': [
    ...[
      'Order 33 6 12 34 56 78',
      'Code 44 7700 900123',
      'Ref 91 98236 40195',
      'ID 49 151 23456789',
    ].map((says) => goes(says, says, says.replace(/\d.*/, '{phone}'))),
    goes('VAT 212-555-0123', 'VAT 212-555-0123', 'VAT {phone}'),
    goes('KESSLER/612 345 678', 'KESSLER/612 345 678', 'KESSLER/{phone}'),
    goes('TEL/612-345-678', 'TEL/612-345-678', 'TEL/{phone}'),
    goes('TVA 06 12 34 56 78', 'TVA {phone}'),
  ],
  // The groups of a phone in no layout the short texts read stay there.
  'a phone in the groups of an amount, or beside one': [
    goes('Call 612 345 678 today', 'Call 612 345 678 today', 'Call {phone} today'),
    goes('0171 123.4567', '0171 123.4567', '{phone}'),
    goes('212 555.0123', '212 555.0123', '{phone}'),
    goes('49 171.1234567', '49 171.1234567', '{phone}'),
    goes('612 34 56 78 EUR', '612 34 56 78 EUR', '{phone} EUR'),
    goes('Call 612 345 678 try again', 'Call 612 345 678 try again', 'Call {phone} try again'),
    goes('612 345 678 EUR 50', '612 345 678 EUR 50', '{phone} EUR 50'),
    goes('Order 45 0612345678', 'Order 45 0612345678', 'Order {phone}'),
    goes('Total 250000.00 06 12 34 56 78', 'Total 250000.00 {phone}'),
    goes('0,0612345678', '0,0612345678', '0,{phone}'),
    goes('48.856614 0612345678', '48.856614 0612345678', '48.856614 {phone}'),
    goes('49.171.1234567', '49.171.1234567', '{phone}'),
    goes('33.6.12.34.56.78', '33.6.12.34.56.78', '{phone}'),
    goes('4111111111111111 EUR', '[CARD NUMBER] EUR'),
    goes('0,4111111111111111', '0,[CARD NUMBER]'),
  ],
  'a bank account however it is typed': [
    goes('RIB : 20041 01005 0500013M026 06', 'RIB : [ACCOUNT NUMBER]'),
    goes('RIB : 20041010050500013M02606', 'RIB : [ACCOUNT NUMBER]'),
    goes('Le RIB est 30006 00001 12345678901 89, merci.', 'Le RIB est [ACCOUNT NUMBER], merci.'),
    goes('CNI - RIB DE89 3704 0044 0532 0130 00', 'CNI - RIB [IBAN]'),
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
    goes('rkesselring=web.example@mailer.vendor.example', '{email}'),
    goes('r&d.kesselring@web.example', '{email}'),
    goes('Write to kesselring/robert@web.example', 'Write to {email}'),
    goes('kesselring!robert@web.example', '{email}'),
    goes('robert~kesselring@web.example', '{email}'),
    goes("d'angelo@web.example", '{email}'),
    goes('email=zq@web.example', 'email={email}'),
    goes('https://web.example/x?a=b&c=zq@web.example', 'https://web.example/x?a=b&c={email}'),
  ],
  'a phone beside a day or an hour': [
    ...[
      ['2026-12-31 14:30 ', ' called'],
      ['2026-12-31 14:30:05 ', ''],
      ['14:30 ', ''],
      ['31/12/2026 ', ' Mme X'],
      ['2026-12-31 14.30 ', ''],
      ['2026-12-31 14-30 ', ''],
      ['9.00-17.30 ', ''],
    ].map(([ahead, past]) => goes(`${ahead}06-12-34-56-78${past}`, `${ahead}{phone}${past}`)),
    goes('Appel 31/12/2026 06 12 34 56 78', 'Appel 31/12/2026 {phone}'),
    goes('Le 31 d\u00e9cembre 2026 01 23 45 67 89', 'Le 31 d\u00e9cembre 2026 {phone}'),
    goes('14:30 20-12-34-56', '14:30 20-12-34-56', '14:30 {phone}'),
    goes('Passport 12 0151 23456789', 'Passport 12 0151 23456789', 'Passport {phone}'),
    goes('Kessler 0151 20861212', 'Kessler {phone}'),
    goes('Call 31/12 212.555.0147', 'Call 31/12 {phone}', 'Call 31/{phone}'),
  ],
  'a phone, whatever word comes after it': [
    ...[
      'Call 2125550147 to confirm the appointment.',
      'Please ring 33612345678 to arrange delivery',
      'Customer reachable on 2125550147 to discuss the refund',
      'Number 2125550147 Ms Kessler',
      'New number 2125550147 go through reception',
      'Client 33612345678 KO',
      'Caller 2125550147 requests a callback',
      'Customer 2125550147 visits the shop, 33612345679 files a claim',
      'Il numero 3331234567 mio padre',
      '2125550147 Ft Worth office',
      '2125550147 PHP developer, 2125550148 CAD team, 2125550149 Go ahead',
      '2125550147 To: reception',
      '2125550147 Euro Car Parts',
      'DHS 2125550147, CAD: 2125550148',
      'Ask at 2125550147 and pay 50000 EUR',
    ].map((says) => goes(says, says, says.replace(/\d{10,}/g, '{phone}'))),
    goes(
      'Reach her at 612 345 678 to arrange delivery',
      'Reach her at 612 345 678 to arrange delivery',
      'Reach her at {phone} to arrange delivery',
    ),
    goes(
      'Send it to 612 345 678,50 rue des Lilas',
      'Send it to 612 345 678,50 rue des Lilas',
      'Send it to {phone},50 rue des Lilas',
    ),
    goes(
      'Phone changed from 2125550147 to 2125550148',
      'Phone changed from 2125550147 to 2125550148',
      'Phone changed from {phone} to {phone}',
    ),
    goes(
      'from=33612345678 to=33698765432',
      'from=33612345678 to=33698765432',
      'from={phone} to={phone}',
    ),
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
  'that say a day and an hour': [
    'On 2026-12-31 14:30, the server stopped.',
    '<p>Sent: 31.12.2026 14:30</p>',
    'Le 31.12.2026 14:30, le client a \u00e9crit :',
    '2026-12-31 14:30:05,123 ERROR main - timeout',
    '2026-12-31 14:30:05.123456789 [1234] INFO main',
    '12-31-2026 2:30 PM, 12-31-26 2:30 PM, 31.12.26 14:30',
    '2026-12-31 15 personnes, 2026-01-15 2026-02-15',
    'Du 01.01.2026-31.12.2026, du 01.01.26-31.12.26, 01.2026-06.2027',
    'Le 31 12 2026, le 31 12 2026 14:30, le 31/12/2026 14 30',
    'Scan 2026-12-31 10.15.30.png, backup-2026-12-31-10-15-30.zip',
    'Backup 2026-12-31 14-30-05 done, 2026-12-31 14-30 done',
    '20261231143005, 20261231-143005, 20261231 1430, 202612311430',
    '2026/12/31 10.15.30, 31/12/26 14 30 05, 2026-12-31T10:15:30Z',
    'Dec 31 2026 14:30:05, 31 d\u00e9c. 2026 14.30, 31 Dezember 2026 14 30',
    'Date: Thu, 31 Dec 2026 14:30:05 +0100 (CET)',
    'Open 09.00-17.30, 9.00-12.30 14.00-17.30, 14:30-16:00',
    'In 2026 12 345 visitors, 2023 2024, 2024-2025',
    'By fax 31.12.2026 14:30',
  ],
  'that say an amount or a quantity': [
    'Total: 250000.00 EUR',
    'Invoice amount 125000.00 EUR paid',
    'EUR 100000.00',
    '$150000.00, \u00a3100000.00, $ 1 234 567.89',
    'Total: 1234567.89 EUR',
    'Total 250000.00, ratio 1234567.89, rate 0,1234567890',
    'EUR 45000-55000',
    'EUR 250000.00-300000.00',
    '45 000-55 000 \u20ac',
    'de 12 345 678 \u00e0 23 456 789 EUR',
    '1234567890 \u20ac',
    '10000000000 VND',
    'JPY 1234567890',
    '12 345 678 US dollars',
    '10 000 000 F CFA',
    '12 345 678 DH',
    '12 345 678 TRY',
    'US$ 1234567890, R$ 1234567890,00',
    'Total 12 500 000,50',
    'Total (EUR): 12 345 678',
    'Betrag: 12.500.000,50',
    'Prix 1 250 000,00 \u20ac HT soit 1 500 000,00 \u20ac TTC',
    '12 345 678 \u5186, 12 345 678 z\u0142',
    '10 000 000, 12 500 000, 250 000 000',
    '100000.55 %, 12 345 678 %',
    '1073741824 bytes, 12 345 678 rows, 12 345 678 lignes',
    'memory 1073741824 KB, 250000 Ko, waited 1500000000 ms',
    '1073741824 bytes read, 1234567890 rows were imported, 2147483648 requests per day',
    '1234567890 EUR paid, 2147483648 USD in all',
    'Envase sin 123 456 789 unidades',
    'Qty 10 1250.00 12500.00',
    '10 12.50 125.00 0.2 25.00',
    '<td>EUR</td><td>1234567890</td>',
  ],
  'that say a code or a company': [
    'Order 4500-123456',
    'PO 4500 123456',
    'Dossier 12 345 678',
    'Invoice 2026-000123, 2026-000123, INV-2026-000123-01',
    'SAP-4500-123456, #4500-123456',
    'SIREN 732 829 320, TVA BE 0412.345.678',
    'RUT 76.123.456-7',
    'EIN 12-3456789',
    '<td>Order</td><td>4500-123456</td>',
    'ABN 51 824 753 556, NIP 123-456-78-90, EIN 12-3456789',
  ],
  'that a machine writes': [
    '{"id":7004512345,"qty":3}',
    '{"amount":250000.00,"created":1767225600000,"exp":1767225600,"lat":48.85661400}',
    '{"ids":[7004512345,7004512346],"rows":{"from":[1767225600000]}}',
    '{"orderId":"7004512345","createdAt":"1760123456789"}',
    '{"from":1767225600}',
    '{"to":1767225600000,"from":20261231143005}',
    '{"smsSentAt":1767225600,"called_at":1767225600,"phoneId":7004512345}',
    '{"contactId":7004512345,"number":7004512345,"customer":2125550147}',
    '{"desktop":23456789,"mobile":123456789}',
    '{&quot;id&quot;:7004512345}',
    '<ts>1767139200000</ts>',
    '<OrderId>7004512345</OrderId>, <order id="7004512345">',
    '<Qty>5</Qty><OrderId>7004512345</OrderId><Total>100000</Total><Tax>20000</Tax>',
    '<object_id>7004512345</object_id><time_ms>1</time_ms><link_id>7004512345</link_id>',
    '<Order_Number__c>7004512345</Order_Number__c><Quantity__c>5</Quantity__c>',
    '<Year>2027</Year><Month>12</Month><Day>31</Day><Hour>14</Hour>',
    '<Lat>48.8566</Lat><Lng>2.352221</Lng>, <x>12</x> <y>34</y> <z>56</z> <u>78</u> <v>90</v>',
    'created=1767225600000&id=7004512345',
    'HRESULT: -2147024891',
    'Error code 2147942405, error -2147217900',
    'errno 2147942405, SQLCODE=-1234567890, exit code -1073741819',
    "Code d'erreur : 2147942405, returned -2147024891, 0x80070005 (-2147024891)",
    'memory 1073741824 bytes',
    'Token issued at 1767225600, timestamp 1760123456789',
    'created=1767225600, expires 1767225600, since 1767225600',
    '<ts>1767225600</ts>, "expiresAt":"1767225600"',
    '1767225600 INFO main started',
    '<svg viewBox="0 0 1200 1200"><path d="M10 10 L1200.5 1200.5 C 1 2 3 4 5 6 7 8"/></svg>',
    '<polygon points="100 200 300 400 500 600"/>',
  ],
  'that say a place, a measure or a version': [
    '48.856614, 2.352222',
    'Lat: 48.8566140 Lng: 2.3522219',
    '48.856614 2.352222, -33.8688197, 151.2092955',
    '48,8566140 2,3522219',
    'Latitude 48,8566140123',
    '48 51 24.012 N 2 21 08.123 E',
    'POINT(2.352222 48.856614), geo:48.856614,2.352222',
    'Rate 8.34615917, EUR/USD 1.08345678, -0.00012345678',
    '3.141592653589793',
    '0.1 0.2 0.3 0.4 0.5',
    'x=12.345678, y=98.765432, 99.99999999%',
    'Release version 12.0.4567.1234, v12.0.4567.1234',
    'Outlook 16.0.17126.20132, build 2010.3050.77',
    'Chrome/120.5.6099.2168, Windows 10.0.19045.3803, driver 31.0.15.4601',
    '1.3.6.1.4.1.311.21.8',
  ],
  'that hold the identifier a machine gives': [
    '550e8400-e29b-41d4-a716-446655440000',
    'Request 550E8400-E29B-41D4-A716-446655440000 failed, see {12345678-1234-4123-8123-123456789012}',
    // Its first characters are an Estonian IBAN's, check digits and all.
    'ee203c05-77de-403a-9716-fb1c282ee5fe',
    'Error ID: 1717171717-123456 (-1234567890)',
    'An internal server error has occurred (1717171717-123456 (-1234567890))',
  ],
  'beside the number of an identity card or a passport': [
    // Those of a company.
    'NIF B12345678, NIPC 501234567',
    'Passport 2027, passport of 3 people, 12 passports',
    'Passport expires 20271231, permis de conduire 2026-12-31',
    'Test run 12345678 of the pan ABCDE1234F',
    'ID card printer 1234567, passport scanner SN12345678',
    'Serial X1234567L, part RSSMRA85M01',
    'NIGHTLY RUN 20261231 OK, TEST RUN 12345678 done',
    'driving licence 10 000 EUR paid, passport 1 250 000 EUR',
    'F\u00fchrerschein: 80331 M\u00fcnchen, residence permit 75011 Paris',
    'Permis de conduire 75011, carte de s\u00e9jour 75011 2 rue Neuve',
    "Carta d'identit\u00e0 20121 Milano",
    'Passports: 12500 issued, 1250500 passports: 1250500 in all',
    'My Passport 1000000 KB, ID card 100000 printed',
    'Passport 2026-2036, passport 12312036, DNI 20261231',
  ],
  'beside a phone of eight or nine digits': [
    'Tel: 2027-12-31, phone model 612345679, phone_id=612345679',
    'T\u00e9l\u00e9phone 25000000 unit\u00e9s, telefon 12345678 EUR',
    'Mobile 61234567, PC portable 612345679, cell 12345678 of the grid',
    'Tel. case 00123456, phone order 612345679',
    'Pack 12345678x12, part 612345679x2',
    'Order 612345679, invoice 61234567, ref 501234567',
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
    .replace(/\+3363998\d{4}/g, '{phone}')
    .replace(/(?:33|0)?63998\d{4}/g, '{digits}')
    .replace(/[\w.-]+@example\.invalid/g, '{email}');

/** What may stand between two digits of a number, as the one it replaces was written. */
const BETWEEN = String.raw`[ \u00a0.()/\-]{0,3}`;

/** The digits of a made-up phone, one after the other, whatever parts them. */
const apart = (digits: string): string => digits.match(/\\?./g)!.join(BETWEEN);

/** One of the range kept for fiction, and one no country gives, their country code written or not. */
const MADE_UP = new RegExp(
  String.raw`(?<!\d)(?:\+ ?)?\(?(?:` +
    ['00330', '0033', '330', '33', '0', '']
      .map((code) => apart(String.raw`${code}63998\d\d\d\d`))
      .concat(['0034', '34'].map((code) => apart(`${code}3${String.raw`\d`.repeat(11)}`)))
      .join('|') +
    String.raw`)(?!\d)`,
  'g',
);

/**
 * The same of an engine, which writes each number in the layout of the one it
 * replaces: a phone, and one without its `+`, are both `{phone}`.
 */
export const asAnEngineWrites = (text: string): string =>
  asTheTableWrites(text.replace(MADE_UP, '{phone}')).replaceAll('{digits}', '{phone}');
