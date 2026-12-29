import { describe, expect, it } from 'vitest';

import { cpuTimer } from '../../test/cpuTime.js';
import { cardNumbersIn, isNamedAnIban, isNamedNoCard, readsAsACard } from './cardNumbersInText.js';

/** What a text's card numbers read as, each as written. */
const cardsOf = (text: string): string[] =>
  cardNumbersIn(text).map(([start, end]) => text.slice(start, end));

describe('cardNumbersIn', () => {
  it('finds a card run together or in its groups, split by a space, a dot or a dash', () => {
    for (const card of [
      '4111111111111111',
      '4111 1111 1111 1111',
      '4111-1111 1111.1111',
      '3782 822463 10005',
      '3782 8224 6310 005',
      '5500 0000 0000 0004',
    ]) {
      expect(cardsOf(`Card ${card} on file`), card).toEqual([card]);
    }
    // One digit off, two numbers side by side, a SIRET, an IMEI in its groups.
    for (const text of [
      '4111 1111 1111 1112',
      'Lot 20241105 0001234509',
      'SIRET 732 829 320 00074',
      '49-015420-323751-8',
    ]) {
      expect(cardsOf(text), text).toEqual([]);
    }
  });

  it('finds a card whose groups a slash, a tab, two spaces, an en dash or a bracket split', () => {
    for (const card of [
      '4111/1111/1111/1111',
      '4111 / 1111 / 1111 / 1111',
      '4111  1111  1111  1111',
      '4111\t1111\t1111\t1111',
      '4111\u20131111\u20131111\u20131111',
      '4111 - 1111 - 1111 - 1111',
      '(4111) 1111 1111 1111',
      '4111 1111 1111 (1111)',
      '3782 / 822463 / 10005',
    ]) {
      expect(cardsOf(`Card ${card}, call back`), card).toEqual([card]);
    }
    // The bracket of the text around a card is the text's.
    expect(cardsOf('Paid (4111/1111/1111/1111) today')).toEqual(['4111/1111/1111/1111']);
  });

  it('takes digits so split for a card only where an issuer gives cards that start so', () => {
    // Each passes Luhn, as one run of digits in ten does: a row of years, the
    // columns of a table, a reference.
    for (const text of [
      '2023 / 2024 / 2025 / 2026',
      '2023\t2024\t2025\t2026',
      // A row of years, however it is split: no issuer's card is one.
      '2023 2024 2025 2026',
      '2026-2025-2024-2023',
      '1000  2000  3000  4000',
      '2024/1105/0001/0009',
    ]) {
      const digits = text.replace(/\D/g, '');
      expect(luhn(digits), text).toBe(true);
      expect(cardsOf(text), text).toEqual([]);
    }
  });

  it('finds a card run into the word that says it is one, and none in the digits of a code', () => {
    expect(cardsOf('N\u00ba4111 1111 1111 1111')).toEqual(['4111 1111 1111 1111']);
    expect(cardsOf('CB4111111111111111')).toEqual(['4111111111111111']);
    expect(cardsOf('carte4111-1111-1111-1111')).toEqual(['4111-1111-1111-1111']);
    expect(cardsOf('Visa4111 1111 1111 1111exp 12/27')).toEqual(['4111 1111 1111 1111']);
    for (const text of ['SKU-A4111111111111111', 'casino4111111111111111']) {
      expect(cardsOf(text), text).toEqual([]);
    }
  });

  it('finds a card run into a currency or into letters alone, and none in a code that mixes both', () => {
    for (const [card, after] of [
      ['4111111111111111', 'EUR'],
      ['4111 1111 1111 1111', 'EUR'],
      ['4111-1111-1111-1111', 'USD.'],
      ['4111111111111111', 'expires 12/27'],
      ['4111111111111111', 'AB'],
      ['378282246310005', 'CHF'],
      ['5500 0000 0000 0004', '\u00a3 due'],
    ]) {
      expect(cardsOf(`Paid ${card}${after}`), `${card}${after}`).toEqual([card]);
      expect(cardsOf(`CB${card}${after}`), `CB${card}${after}`).toEqual([card]);
    }
    for (const text of [
      // Letters, then digits again: a serial number, a digest.
      '4111111111111111A7B2',
      '4111 1111 1111 1111EUR50',
      '4111111111111111abcdef0123456789',
      // Fails Luhn: an order number.
      '4111111111111112EUR',
      'Order 4539578763621487FR',
      // Passes it, and no issuer gives a card that starts so: a barcode, a record's id.
      '1000200030004000EUR',
      '003000000000004AAA',
      // Fourteen digits, twenty.
      '41111111111111EUR',
      '41111111111111111111EUR',
    ]) {
      expect(cardsOf(text), text).toEqual([]);
    }
  });

  it('finds a card beside its date and its cryptogram, whatever their layout', () => {
    for (const beside of [
      '12/27',
      '12 27 123',
      '2027',
      '1227 123',
      '12-2027 123',
      '01-01-2032 628',
      '01/01/2032 628',
    ]) {
      expect(cardsOf(`4111 1111 1111 1111 ${beside}`), beside).toEqual(['4111 1111 1111 1111']);
      expect(cardsOf(`${beside} 4111 1111 1111 1111`), beside).toEqual(['4111 1111 1111 1111']);
    }
    // An Amex, its cryptogram of four digits after an expiry whose year has four.
    expect(cardsOf('3782 822463 10005 5678')).toEqual(['3782 822463 10005']);
    expect(cardsOf('3782 822463 10005 01 2026 0822')).toEqual(['3782 822463 10005']);
  });

  it('finds a card any country gives, and leaves the numbers no card starts as', () => {
    for (const card of [
      '2200 0000 0000 0004', // Mir
      '3528 0000 0000 0007', // JCB
      '3600 0000 0000 0008', // Diners, sixteen digits
      '3056 930902 5904', // Diners, fourteen
      '5018 0000 0000 0009', // Maestro
      '6011 0000 0000 0004', // Discover
      '7000 0000 0000 0005', // a fuel card
      '9792 0000 0000 0003', // Troy
      '8600 0000 0000 0007', // UzCard
      '1234 567890 12347', // an airline's, UATP
      '100000000000009',
    ]) {
      expect(luhn(card.replace(/\D/g, '')), card).toBe(true);
      expect(cardsOf(card), card).toEqual([card]);
      expect(cardsOf(`Ref ${card}`), card).toEqual([card]);
    }
    for (const text of [
      '1000 2000 3000 4000',
      '0000000000000000',
      '490154203237518', // an IMEI
      '8933010000000000002', // the number of a SIM card, as long as the longest cards
      '3300 0000 0000 0001',
      '411111111111111118', // eighteen digits: no Visa
      '7328 293200 0074', // a SIRET in a Diners' groups
      '30569309025904', // fourteen digits run together: a SIRET as often
    ]) {
      expect(luhn(text.replace(/\D/g, '')), text).toBe(true);
      expect(cardsOf(text), text).toEqual([]);
    }
  });

  it('takes any number that passes Luhn for a card where the text says one before it', () => {
    for (const before of [
      'Card ',
      'Card on file: ',
      'Carte bancaire n° ',
      'CB: ',
      'Kreditkarte ',
    ]) {
      expect(cardsOf(`${before}1000 2000 3000 4000`), before).toEqual(['1000 2000 3000 4000']);
    }
    for (const before of ['Discard ', 'Carte SIM ', 'Order ', 'Card 12, order ', 'CBX ']) {
      expect(cardsOf(`${before}1000 2000 3000 4000`), before).toEqual([]);
    }
  });

  it('leaves two numbers side by side, each by its own groups or a sign that sets them apart', () => {
    for (const text of [
      '5500 0012 / 3400 0000',
      '5500 0000/0000 0004',
      '5500 0000 - 0000 0004',
      '5500 0000\t0000 0004',
      '550000 0000000004',
      '55000000 00000004',
      '7000-0000 0000 0005',
    ]) {
      expect(luhn(text.replace(/\D/g, '')), text).toBe(true);
      expect(cardsOf(text), text).toEqual([]);
    }
    // Said to be a card, or an issuer's whose groups single signs split, it is one:
    // left, a card typed so would stay readable.
    expect(cardsOf('Card 5500 0000 / 0000 0004')).toEqual(['5500 0000 / 0000 0004']);
    expect(cardsOf('5500-0000 0000 0004')).toEqual(['5500-0000 0000 0004']);
  });

  it('leaves the number the text names an IMEI, but one an American Express starts as', () => {
    expect(luhn('104154203237516')).toBe(true);
    expect(cardsOf('104154203237516')).toEqual(['104154203237516']);
    for (const before of ['IMEI ', 'IMEI: ', 'IMEI 2: ', 'IMEI n° ', 'imei1 = ', 'IMEI/MEID ']) {
      expect(cardsOf(`${before}104154203237516`), before).toEqual([]);
      expect(cardsOf(`${before}378282246310005`), before).toEqual(['378282246310005']);
      expect(cardsOf(`${before}4111111111111111`), before).toEqual(['4111111111111111']);
    }
    expect(isNamedNoCard('Vendor SIRET n° ', '73282932000074')).toBe(true);
    expect(isNamedNoCard('Vendor SIRET n° ', '4111111111111111')).toBe(false);
    expect(isNamedNoCard('Vendor ', '73282932000074')).toBe(false);
  });

  it('says that the text names a number an IBAN, its country before it or not', () => {
    for (const before of ['IBAN ', 'IBAN: ', 'iban n° ', 'IBAN FR76 ', 'IBAN: GB29 NWBK ']) {
      expect(isNamedAnIban(`${before}4111`, before.length), before).toBe(true);
    }
    for (const before of ['', 'Card ', 'IBAN sent, card ', 'IBANK ']) {
      expect(isNamedAnIban(`${before}4111`, before.length), before).toBe(false);
    }
  });

  it('reads a number alone as a card by the same rule', () => {
    expect(readsAsACard('4111 1111 1111 1111', '')).toBe(true);
    expect(readsAsACard('1000200030004000', '')).toBe(false);
    expect(readsAsACard('1000200030004000', 'Card: ')).toBe(true);
    expect(readsAsACard('20241105 0001234509', 'Card: ')).toBe(false);
    expect(readsAsACard('4111 1111 1111 1112', '')).toBe(false);
    // In uneven groups: an Amex's digits, or a card's after the word that says one.
    expect(readsAsACard('378282 246310005', '')).toBe(true);
    expect(readsAsACard('411111 1111111111', '')).toBe(false);
    expect(readsAsACard('411111 1111111111', 'Card: ')).toBe(true);
  });

  it('finds two cards, each beside its expiry or its cryptogram', () => {
    const [visa, mastercard, amex] = [
      '4111 1111 1111 1111',
      '5500 0000 0000 0004',
      '3782 822463 10005',
    ];
    expect(cardsOf(`${visa} ${mastercard}`)).toEqual([visa, mastercard]);
    expect(cardsOf(`${visa} 123 ${mastercard} 456`)).toEqual([visa, mastercard]);
    expect(cardsOf(`${visa} 1227 ${mastercard} 1126`)).toEqual([visa, mastercard]);
    expect(cardsOf(`${visa} ${amex} 5678`)).toEqual([visa, amex]);
  });

  it('finds a card with one more group of four after it, and none where the number goes on', () => {
    expect(cardsOf('4111 1111 1111 1111 6855')).toEqual(['4111 1111 1111 1111']);
    expect(cardsOf('Card 5500-0000-0000-0004-1330, call')).toEqual(['5500-0000-0000-0004']);
    expect(cardsOf('4111111111111111 6855')).toEqual(['4111111111111111']);
    for (const sign of [' ', '.', '-', '/', ' / ', ' - ', '  ']) {
      const card = ['4111', '1111', '1111', '1111'].join(sign);
      expect(cardsOf(`Paid ${card}${sign}6855`), sign).toEqual([card]);
    }
    for (const text of [
      '6855 4111 1111 1111 1111',
      '4111 1111 1111 1111 6855 12',
      '4111 1111 1111 1111 6855 7108',
      // Begins as no issuer's card does, though it passes Luhn, or fails it.
      '1000 2000 3000 4000 6855',
      '4111 1111 1111 1112 6855',
    ]) {
      expect(cardsOf(text), text).toEqual([]);
    }
  });

  it('finds a card beside a phone or another long number, never sixteen digits of a longer one by four', () => {
    for (const beside of ['12345', '0698765432', '06 98 76 54 32', '090-1234-5678', '123456789']) {
      expect(cardsOf(`4111 1111 1111 1111 ${beside}`), beside).toEqual(['4111 1111 1111 1111']);
      expect(cardsOf(`4111111111111111 ${beside}`), beside).toEqual(['4111111111111111']);
    }
    // The last four digits of the number before it are that number's.
    for (const before of ['123-45-6789', '090-1234-5678', '555-902-4471']) {
      expect(cardsOf(`${before} 4111 1111 1111 1111`), before).toEqual(['4111 1111 1111 1111']);
    }
    for (const text of [
      // Twenty-four digits by four.
      '4111 1111 1111 1111 5678 1227',
      '4111 1111 1111 1111 2027 5678',
      '7656 5018 0921 7168 7108 5706',
      // A French account number by four.
      '3422 0949 5438 9252 9650 725',
      '3000 6000 0112 3456 7890 189',
      // No issuer gives a card that starts so.
      '1667 3039 1999 1513 123456789',
    ]) {
      expect(cardsOf(text), text).toEqual([]);
    }
  });

  it('reads the area code of the phone after a card as the phone’s, not as a fifth group of four', () => {
    for (const phone of ['1300 654 321', '1300 654321', '0171 7654309', '1227 / 0171 7654309']) {
      expect(cardsOf(`Card 4111/1111/1111/1111 ${phone}`), phone).toEqual(['4111/1111/1111/1111']);
    }
    // An account number by four ends with a shorter group: it is one number still.
    for (const text of ['4111 1111 1111 1111 7108 570', '4111 1111 1111 1111 7108 5706 12']) {
      expect(cardsOf(text), text).toEqual([]);
    }
  });

  it('takes none of the digits of a US social security number beside a card, though they pass Luhn with it', () => {
    expect(luhn('4000000000009995123')).toBe(true);
    expect(luhn('4111111111111111078')).toBe(true);
    for (const between of [' ', ' - ', ' / ', ' (', '  ']) {
      expect(cardsOf(`4000 0000 0000 9995${between}123-45-6789`), between).toEqual([
        '4000 0000 0000 9995',
      ]);
      expect(cardsOf(`4111 1111 1111 1111${between}078-05-1120`), between).toEqual([
        '4111 1111 1111 1111',
      ]);
    }
  });

  it('takes no part of what the caller found beside a card: a phone, an IBAN', () => {
    const beside = (text: string, found: string): string[] => {
      const start = text.indexOf(found);
      return cardNumbersIn(text, [[start, start + found.length]]).map(([from, to]) =>
        text.slice(from, to),
      );
    };
    expect(luhn('6011111111111117612')).toBe(true);
    expect(beside('6011 1111 1111 1117 / 612 345 678', '612 345 678')).toEqual([
      '6011 1111 1111 1117',
    ]);
    expect(luhn('5390000020504111')).toBe(true);
    expect(beside('BE86 5390 0000 2050 4111 1111 1111 1111', 'BE86 5390 0000 2050')).toEqual([
      '4111 1111 1111 1111',
    ]);
    // What a card holds whole takes nothing from it.
    expect(beside('Card 4111 1111 1111 1111', '1111 1111')).toEqual(['4111 1111 1111 1111']);
  });

  it('leaves the year before a card, though it passes Luhn with the card’s first groups', () => {
    expect(luhn('2028411111111111')).toBe(true);
    expect(cardsOf('2028 4111 1111 1111 1111')).toEqual(['4111 1111 1111 1111']);
    // The year after it too, though the eighteen digits they make pass Luhn.
    expect(luhn('550000000000000426')).toBe(true);
    expect(cardsOf('5500 0000 0000 0004 26')).toEqual(['5500 0000 0000 0004']);
  });

  it('takes a text of 100,000 characters in one pass, whatever it holds', () => {
    for (const [name, unit] of [
      ['cards', '4111 1111 1111 1111 '],
      ['cards with slashes', '4111/1111/1111/1111/'],
      ['groups of four', '4111 '],
      ['digits', '4'],
      ['digits and three signs', '4 - '],
      ['spaces', ' '],
      ['a letter after each group', '4111 1111 1111 1111a '],
    ]) {
      const text = `${unit.repeat(Math.ceil(100_000 / unit.length))}x`;
      const worked = cpuTimer();
      cardNumbersIn(text);
      expect(worked(), name).toBeLessThan(2_000);
    }
  });
});

/** The Luhn check, written apart from the product's. */
function luhn(digits: string): boolean {
  return (
    [...digits]
      .reverse()
      .map(Number)
      .reduce((sum, digit, at) => {
        const doubled = at % 2 === 1 ? digit * 2 : digit;
        return sum + (doubled > 9 ? doubled - 9 : doubled);
      }, 0) %
      10 ===
    0
  );
}
