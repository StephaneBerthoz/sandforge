import { describe, expect, it } from 'vitest';
import { nationalPhonesIn } from './nationalPhones.js';

/** The numbers found in a text, as the text writes them. */
const found = (text: string): string[] =>
  nationalPhonesIn(text).map(({ start, end }) => text.slice(start, end));

describe('a phone number written without its country code', () => {
  it.each([
    '06 12 34 56 78',
    '06.12.34.56.78',
    '01-23-45-67-89',
    '(212) 555-0123',
    '(212)555-0123',
    '212-555-0123',
    '212.555.0123',
    '212 555 0123',
    '1-800-555-0123',
    '1 (212) 555-0123',
    '020 7946 0958',
    '(020) 7946 0958',
    '0161 496 0000',
    '01632 960123',
    '07700 900 123',
    '0470 12 34 56',
    '02 123 45 67',
    '079 123 45 67',
    '0412 345 678',
    '02 9876 5432',
    '0171 1234567',
    '06-12345678',
    '612 34 56 78',
    '(11) 91234-5678',
    '11 91234-5678',
    '03-1234-5678',
    '090-1234-5678',
    '0033 6 12 34 56 78',
  ])('reads %s, alone or among words, by its groups', (number) => {
    expect(found(number)).toEqual([number]);
    expect(found(`Call Jane on ${number}, urgent`)).toEqual([number]);
    expect(found(`Rappeler Jane (${number}).`)).toEqual([number]);
  });

  it.each([
    ['Tel 0612345678', '0612345678'],
    ['tel:0612345678', '0612345678'],
    ['Tél. : 0612345678', '0612345678'],
    ['Tél portable 0612345678', '0612345678'],
    ['Téléphone mobile : 0612345678', '0612345678'],
    ['N° de téléphone 0612345678', '0612345678'],
    ['Tel 06/12/34/56/78', '06/12/34/56/78'],
    ['Portable 0612345678', '0612345678'],
    ['Phone number: 2125550123', '2125550123'],
    ['Mobile 2125550123', '2125550123'],
    ['cell 2125550123', '2125550123'],
    ['Fax 0123456789', '0123456789'],
    ['Telefon 12345678', '12345678'],
    ['Telefonnummer 017112345678', '017112345678'],
    ['Handy 017112345678', '017112345678'],
    ['Teléfono 912 345 678', '912 345 678'],
    ['Móvil 612345678', '612345678'],
    ['Telemóvel 912345678', '912345678'],
    ['Celular 11912345678', '11912345678'],
    ['Cellulare 3471234567', '3471234567'],
    ['Telefoon 0612345678', '0612345678'],
    ['WhatsApp 0033612345678', '0033612345678'],
    ['TEL 0612345678', '0612345678'],
    ['Tel.: 030 / 12345678', '030 / 12345678'],
    ['Tlf 40 12 34 56', '40 12 34 56'],
  ])('reads the number after a word that says phone: %s', (text, number) => {
    expect(found(text)).toEqual([number]);
  });

  it('reads each of the numbers one word says, and each of those side by side', () => {
    expect(found('Tel 0612345678 / 0123456789')).toEqual(['0612345678', '0123456789']);
    expect(found('Tel 0612345678 ou 0123456789')).toEqual(['0612345678', '0123456789']);
    expect(found('06 12 34 56 78 01 23 45 67 89')).toEqual(['06 12 34 56 78', '01 23 45 67 89']);
    expect(found('12/05 06 12 34 56 78')).toEqual(['06 12 34 56 78']);
    expect(found('75001 06 12 34 56 78')).toEqual(['06 12 34 56 78']);
  });

  it('reads a mobile in those groups, Belgian pairs after BE among them', () => {
    expect(found('Jane 0412 345 678')).toEqual(['0412 345 678']);
    expect(found('Jane 0412.345.678')).toEqual(['0412.345.678']);
    expect(found('BE 0470 12 34 56')).toEqual(['0470 12 34 56']);
    expect(found('Entreprise 020 7946 0958')).toEqual(['020 7946 0958']);
  });

  it('takes the extension with its number', () => {
    expect(found('Call 212-555-0123 x12 today')).toEqual(['212-555-0123 x12']);
    expect(found('Tel 0123456789 poste 12')).toEqual(['0123456789 poste 12']);
  });

  it.each([
    // Ten digits in a row, no word: an order's.
    '0123456789',
    '0612345678',
    '2125550123',
    'Commande 0123456789',
    '0612345678 mobile',
    // A company's number in Belgium, and those of VAT, whose groups are an Australian mobile's.
    'BE 0412.345.678',
    'BE 0412 345 678',
    'TVA BE 0412.345.678',
    'TVA: 0412 345 678',
    'BTW 0412 345 678',
    'BTW-nr. 0412 345 678',
    'VAT number 0412 345 678',
    'BCE 0412.345.678',
    'KBO 0412.345.678',
    'KBO nr 0412 345 678',
    "Numéro d'entreprise 0412.345.678",
    'N° entreprise 0412 345 678',
    'Ondernemingsnummer 0412.345.678',
    'KvK 06 12345678',
    'ACN 0412 345 678',
    // Alone, by its check digits.
    '0412.345.614',
    'Acme 0412.345.614 Bruxelles',
    // References, versions, identifiers of a company or a product.
    'REF-2024-000123',
    'Invoice 2024-000123-4567',
    'Ref 2024/1105/0001',
    'Build 10.0.19045.3803',
    'Server 010.12.34.56',
    'Version 612.34.56.78',
    'Mobile 10.0.19045.3803',
    'SIRET 732 829 320 00074',
    'SIREN 732 829 320',
    '612 345 679',
    'EAN 3017620422003',
    '3 017620 422003',
    'ISBN 978-2-07-036822-8',
    'ISBN 0-306-40615-2',
    'EIN 12-3456789',
    'SSN 123-45-6789',
    'Lot 12345678',
    // The groups of a North American number, on digits none starts with.
    '555-123-4567',
    '100-200-3000',
    // Those groups after a word that names a code, or inside a longer one.
    'Order 212-555-0123',
    'Part no. 212-555-0123',
    'Commande n° 212-555-0123',
    'Part-212-555-0123',
    '212-555-0123-A',
    '212-555-0123-44',
    'AB212-555-0123',
    '#212-555-0123',
    // Dates, times, lists and sizes.
    '2024 05 06 12 34 56',
    '2024-05-06-12-34-56',
    '05 06 12 34',
    'Steps 01 02 03 04 05',
    'Lot 05 06 12 34 56 78',
    'Tel 12/05/2024',
    'Mobile 2024-000123',
    'Mobile 20241105',
    // Amounts, and what is sold under a word that says phone.
    'Mobile 1 234 567,00 €',
    'Portable 12 500 000 €',
    'Mobile 3017620422003',
    'PC portable 0123456789',
    'Portable 3017620422',
    'Cell 12345678',
    'Mobile app 0123456789',
    'Phone case 0123456789',
    'Commande mobile 0123456789',
    'iPhone 0123456789',
    'Hotel 0123456789',
    'Tel 4111 1111 1111 1111',
    'Tel 1234',
    'https://shop.example/tel/0612345678',
  ])('leaves %s', (text) => {
    expect(found(text)).toEqual([]);
  });
});
