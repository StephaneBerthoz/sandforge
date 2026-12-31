import { describe, expect, it } from 'vitest';
import { nationalPhonesIn, phonesSaidIn } from './nationalPhones.js';
import { cpuTimer } from '../../test/cpuTime.js';

/** The numbers found in a text, as the text writes them. */
const found = (text: string, field?: string): string[] =>
  nationalPhonesIn(text, field).map(({ start, end }) => text.slice(start, end));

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
    '33 6 12 34 56 78',
    '33.1.98.76.54.32',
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
    // The digits of a day and its time, in the pairs of a number.
    ['Tel 06 12 24 14 30', '06 12 24 14 30'],
    ['Phone 800 555 0000', '800 555 0000'],
    ['Freephone tel 0800 000000', '0800 000000'],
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

  it.each([
    ['Telefonnummer 0171 123 4567', '0171 123 4567'],
    ['Handy-Nr. 0123 456 7890', '0123 456 7890'],
    ['Privatnummer 0123 456 7890', '0123 456 7890'],
    ['Festnetznummer 0123 456 7890', '0123 456 7890'],
    ['Kontaktnummer 0123 456 7890', '0123 456 7890'],
    ['Mobielnummer 06-12345678', '06-12345678'],
    // Whoever the word names has a phone; a restaurant takes reservations by one.
    ['Customer 415-555-1234', '415-555-1234'],
    ['Reservations 415-555-1234', '415-555-1234'],
    ['Commande 06 12 34 56 78', '06 12 34 56 78'],
    ['Dossier 06 12 34 56 78', '06 12 34 56 78'],
    // A mobile in five hundred reads as a day and a time: a word has to say it is one.
    ['06 12 24 14 30', '06 12 24 14 30'],
    ['Appeler le 06 12 24 14 30', '06 12 24 14 30'],
    ['Joignable au 06 12 24 14 30', '06 12 24 14 30'],
    ['Appel du 06 12 24 14 30', '06 12 24 14 30'],
    ['Le 06 12 34 56 78', '06 12 34 56 78'],
  ])('reads a number that a word like those does not make a code: %s', (text, number) => {
    expect(found(text)).toEqual([number]);
  });

  it("reads the name of a field as the word before its value: a serial number, an order's", () => {
    for (const field of [
      'Serial_Number__c',
      'SerialNumber',
      'Part__c',
      'Part_No__c',
      'Order_Number__c',
      'Product_Code__c',
      'External_Reference__c',
      'Rechnungsnummer__c',
      'Numero_de_serie__c',
      'Customer_Number__c',
      'VAT_Number__c',
      'ns__Tracking_Id__c',
    ]) {
      expect(found('0123 456 7890', field), field).toEqual([]);
      expect(found('415-555-1234 / 415-555-1235', field), field).toEqual([]);
      // A word of the value says otherwise.
      expect(found('Call Jane on 415-555-1234', field), field).toEqual(['415-555-1234']);
      expect(found('Tel 0612345678', field), field).toEqual(['0612345678']);
    }
    for (const field of [
      'KBO__c',
      'Enterprise_Number__c',
      'Numero_entreprise__c',
      'Company_No__c',
    ]) {
      expect(found('0412 345 678', field), field).toEqual([]);
    }
    expect(found('0412 345 678', 'Company_Phone__c')).toEqual(['0412 345 678']);
    expect(found('02.10.33.45.67', 'Version__c')).toEqual([]);
    for (const field of ['Subject', 'Item_Description__c', 'Contact_Number__c', 'Order_Notes__c']) {
      expect(found('0123 456 7890', field), field).toEqual(['0123 456 7890']);
    }
    // No order number is written in the five pairs of a French phone.
    expect(found('06 12 34 56 78', 'Order_Number__c')).toEqual(['06 12 34 56 78']);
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
    'Enterprise number 0412.345.678',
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
    'Order 33 6 12 34 56 78',
    'Part-212-555-0123',
    '212-555-0123-A',
    '212-555-0123-44',
    'AB212-555-0123',
    '#212-555-0123',
    // A word that names a code and "number" in one, German and Dutch.
    'Rechnungsnummer 0123 456 7890',
    'Auftragsnr. 0123 456 7890',
    'Bestellnummer: 0123 456 7890',
    'Seriennummer 0123 456 7890',
    'Kunden-Nr. 0123 456 7890',
    'Kontonummer 0123 456 7890',
    'Artikelnummer 0123 456 7890',
    'Factuurnummer 06-12345678',
    'Zaaknummer 06-12345678',
    // Other words that name one.
    'Factuur 06-12345678',
    'Expediente 912 34 56 78',
    'Albarán 612 34 56 78',
    'Artikel 0123 456 7890',
    'Vorgang 0123 456 7890',
    'Barcode 0123 456 7890',
    'Account 415-555-1234',
    'Acct. 415-555-1234',
    'Claim 415-555-1234',
    'Claim number 415-555-1234',
    'Customer no 415-555-1234',
    'Customer number: 415-555-1234',
    'Booking 415-555-1234',
    'Reservation 415-555-1234',
    'Shipment 415 555 1234',
    'Parcel 415 555 1234',
    'RMA 415-555-1234',
    'WO 415-555-1234',
    'Meter 415 555 1234',
    'Meter reading 234 567 8901',
    'Drawing 0123-456-7890',
    'Policy number is 415 555 1234',
    'Référence interne 0123 456 7890',
    'Range 200-300-4000',
    'Total 234 567 8901',
    '$234 567 8901',
    '234 567 8901 EUR',
    // Pairs after a word that names no one's: a version, a draw, a serial number.
    'Version 02.10.33.45.67',
    'Section 01.02.04.06.08',
    'Tirage 05 12 23 34 45',
    'S/N 01-23-45-67-89',
    'Lot 01 22 33 44 55',
    'Horaires 08 12 14 18 20',
    '05 10 15 20 25',
    'Tailles 02 04 06 08 10',
    // Dates, times, lists and sizes.
    'Réunion du 06 12 24 14 30',
    'RDV 06 12 24 14 30',
    'Le 06.12.24.14.30',
    'Intervention 05.06.24.09.15',
    '2024 05 06 12 34 56',
    '2024-05-06-12-34-56',
    '05 06 12 34',
    'Steps 01 02 03 04 05',
    'Lot 05 06 12 34 56 78',
    'Tel 12/05/2024',
    'Fax 12 05 24 0930',
    'Phone 10 11 24 0930',
    'Tel. 24 12 2024 10 30',
    'Tel 8 10 2024 18 30',
    'Mobile 2024-000123',
    'Mobile 20241105',
    // Amounts, and what is sold under a word that says phone.
    'Phone 25 000 000',
    'Phone 12 500 000',
    'Phone 25.000.000',
    'Fax 25000000',
    'Phones: 12345678 units',
    'Telefon 12345678 Stk',
    'Téléphones 12345678 pièces',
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

describe('phonesSaidIn', () => {
  /** The digits of each, and what stands there. */
  const said = (text: string, before?: string): string[] =>
    phonesSaidIn(text, before === undefined ? undefined : () => before).map(
      ({ start, end, digits }) => `${digits} ${text.slice(start, end)}`,
    );

  it('finds a number after a word that says phone, in a sentence, a label or a key', () => {
    for (const text of [
      'Tel: 612345679',
      'tel\n612345679',
      'Phone number is 612345679, she says',
      'Mobile: 612345679',
      '"phone":"612345679"',
      'home_phone=612345679',
      '\u643a\u5e2f\u96fb\u8a71\uff1a612345679',
    ]) {
      expect(said(text), text).toEqual(['612345679 612345679']);
    }
    expect(said('612345679', 'Tel\n')).toEqual(['612345679 612345679']);
    expect(said('612345679', 'Order ')).toEqual([]);
  });

  it('reads eight or nine digits after a label of a mobile, and none after the thing sold', () => {
    expect(said('Mobile: 412345678')).toEqual(['412345678 412345678']);
    expect(said('Mob: 61234567')).toEqual(['61234567 61234567']);
    expect(said('Mobile 61234567')).toEqual([]);
    expect(said('PC portable: 61234567')).toEqual([]);
  });

  it('finds a number its extension is run into, and leaves a quantity', () => {
    expect(said('212-555-0147ext33')).toEqual(['2125550147 212-555-0147ext33']);
    expect(said('+44 20 7946 0958x12')).toEqual(['442079460958 +44 20 7946 0958x12']);
    expect(said('12345678x12')).toEqual([]);
    expect(said('Order 212-555-0147ext33')).toEqual([]);
  });

  it('takes a time in proportion to the text', () => {
    for (const text of ['tel ', 'tel: 1', '12 ', '1-', '(1)', '0612345678x', 'tel number is ']) {
      const spent = cpuTimer();
      phonesSaidIn(`${text.repeat(131_072 / text.length)}12345678`);
      expect(spent(), text).toBeLessThan(2_000);
    }
  });
});
