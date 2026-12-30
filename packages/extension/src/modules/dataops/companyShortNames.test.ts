import { describe, expect, it } from 'vitest';
import { asATextNames, saysACompany, shortNameOf, shortNamesIn } from './companyShortNames.js';

/** A text with each short name of the company written "X". */
function without(text: string, name: string): string {
  const short = shortNameOf(name);
  let written = '';
  let at = 0;
  for (const [start, end] of short === undefined ? [] : shortNamesIn(text, short, true)) {
    written += `${text.slice(at, start)}X`;
    at = end;
  }
  return written + text.slice(at);
}

describe('shortNameOf', () => {
  it.each([
    'SA SAS SASU SARL EURL SCI SNC Inc LLC Ltd PLC Corp Co GmbH AG KG SE SL SpA Srl BV NV Ltda KK AB AS A/S ApS Oy'.split(
      ' ',
    ),
    [
      'S.A.',
      'S.A.S.',
      'S.A.S',
      'S. A. S.',
      'S.p.A.',
      'S.r.l.',
      'S.à r.l.',
      'B.V.',
      'K.K.',
      'Sp. z o.o.',
    ],
    [
      'Inc.',
      'Ltd.',
      'Corp.',
      'Co.',
      'Limited',
      'Incorporated',
      'Corporation',
      'inc',
      'gmbh',
      'Sarl',
    ],
    [
      '& Co',
      '& Co.',
      '& Cie',
      'et Cie',
      'and Company',
      'GmbH & Co. KG',
      'Co., Ltd.',
      'S.A. de C.V.',
      'Pty Ltd',
    ],
  ])('takes a known legal form from the end of a name: %s…', (...forms) => {
    for (const form of forms) {
      for (const name of [
        `Lumiere Fictive ${form}`,
        `Lumiere Fictive, ${form}`,
        `Lumiere Fictive (${form})`,
      ]) {
        expect(shortNameOf(name), name).toBe('Lumiere Fictive');
      }
    }
  });

  it.each([
    ['Quenneville SAS', 'Quenneville'],
    ['ACME S.A.', 'ACME'],
    ['Procter & Gamble Co', 'Procter & Gamble'],
    ['Air France SA', 'Air France'],
    ['eBay Inc.', 'eBay'],
    ['Karim Fictif SAS', 'Karim Fictif'],
    ['Studio 54 SAS', 'Studio 54'],
  ])('keeps what is left as the name writes it: %s', (name, short) => {
    expect(shortNameOf(name)).toBe(short);
  });

  it.each([
    // No legal form at its end.
    'Lumiere Fictive',
    'Lumieresas',
    'SAS Lumiere Fictive',
    'Lumiere SAS Fictive',
    'Marcel Se',
    'Zen Garden Spa',
    'SAS',
    '',
    // What is left is a word of any text, or too short to say who.
    'Orange SA',
    'ORANGE S.A.',
    'Total SE',
    'Air SAS',
    '3M Co',
    'Énergie SARL',
    'Paris SAS',
    'Marie SARL',
    'Karim SAS',
    'Chantal SARL',
    'Giulia Srl',
    'Excel SARL',
    'Windows Ltd',
    '12 Volt SAS',
    'New Order Ltd',
    'Service Client SARL',
    'The Company Inc.',
    // Nothing in it tells it from a word.
    'quenneville sas',
    '2000 SARL',
  ])('looks for nothing less than the whole name: "%s"', (name) => {
    expect(shortNameOf(name)).toBeUndefined();
  });
});

describe('shortNamesIn', () => {
  it.each([
    ['Lumiere Fictive - renouvellement', 'X - renouvellement'],
    ["Contrat Lumiere Fictive, l'avis de Lumiere Fictive", "Contrat X, l'avis de X"],
    ['Lumiere\nFictive a signé', 'X a signé'],
    ['Lumiere Fictive-Vertrag', 'X-Vertrag'],
    // Its legal form goes with it, whichever it is and however it is written.
    ['Lumiere Fictive SAS', 'X'],
    ['Lumiere Fictive S.A.S. - 2026', 'X - 2026'],
    ['Lumiere Fictive (SASU), Paris', 'X, Paris'],
    ['Lumiere Fictive, Inc. called', 'X. called'],
    ['Lumiere Fictive GmbH & Co. KG', 'X'],
    ['Lumiere Fictive SA renewal', 'X renewal'],
  ])('finds the name with its capitals, and the legal form after it: %s', (text, expected) => {
    expect(without(text, 'Lumiere Fictive SAS')).toBe(expected);
  });

  it.each([
    'une lumiere fictive',
    'LUMIERE fictive',
    'LUMIERES FICTIVES',
    'Lumiere fictive',
    'Lumiere Fictivement',
    'Fictive Lumiere',
    'Lumiere, Fictive',
    'SAS',
  ])('leaves what is written otherwise: %s', (text) => {
    expect(without(text, 'Lumiere Fictive SAS')).toBe(text);
  });

  it('finds none in capitals unless asked to', () => {
    expect(shortNamesIn('DEVIS LUMIERE FICTIVE', 'Lumiere Fictive')).toEqual([]);
    expect(shortNamesIn('DEVIS LUMIERE FICTIVE', 'Lumiere Fictive', true)).toEqual([[6, 21]]);
  });

  it('finds a name of several words in a text in capitals, its accents there or not', () => {
    for (const [name, text, expected] of [
      ['Lumiere Fictive SAS', 'DEVIS LUMIERE FICTIVE', 'DEVIS X'],
      ['Lumiere Fictive SAS', 'LUMIERE FICTIVE S.A.S. - 2026', 'X - 2026'],
      ['Société Zélande SARL', 'SOCIETE ZÉLANDE, LYON', 'X, LYON'],
      ['A. Quenneville + Fils SA', 'A. QUENNEVILLE + FILS', 'X'],
      // The signature of an email, on its own line.
      ['Quorvath Reliures SARL', 'Cordialement,\nQUORVATH RELIURES', 'Cordialement,\nX'],
    ]) {
      expect(without(text, name), text).toBe(expected);
    }
  });

  it('leaves a word alone in a text in capitals, which writes any word so', () => {
    for (const [name, text] of [
      ['Matelas SARL', 'LIVRAISON MATELAS'],
      ['Acme SAS', 'ACME'],
      // Words of work: such a name has no short one, in capitals or not.
      ['Service Client SARL', 'SERVICE CLIENT'],
    ]) {
      expect(without(text, name)).toBe(text);
    }
  });

  it('leaves in a text in capitals the words any text says, whatever company is named by them', () => {
    for (const [name, text] of [
      ['Le Monde SAS', 'TOUT LE MONDE EST LA'],
      ['Fast Track Ltd', 'FAST TRACK THIS ORDER'],
      ['Blue Screen Ltd', 'BLUE SCREEN AFTER UPDATE'],
      ['Black Box SAS', 'BLACK BOX TEST'],
      ['Grand Large SARL', 'LE GRAND LARGE'],
    ]) {
      expect(without(text, name), text).toBe(text);
    }
    // With its capitals, it is the company; and one word that is its own is enough.
    expect(without('Abonnement Le Monde', 'Le Monde SAS')).toBe('Abonnement X');
    expect(without('BLACK QUORVATH', 'Black Quorvath Ltd')).toBe('X');
    expect(without('SOIREE STUDIO 54', 'Studio 54 SAS')).toBe('SOIREE X');
  });

  it('takes with it no word that only begins as a legal form', () => {
    for (const [text, expected] of [
      ['Acme co-signed', 'X co-signed'],
      ['Acme Co-owner', 'X Co-owner'],
      ['Acme se retire', 'X se retire'],
      ['Acme incident', 'X incident'],
      ['Acme (SAS, Paris)', 'X (SAS, Paris)'],
    ]) {
      expect(without(text, 'Acme Ltd'), text).toBe(expected);
    }
    expect(without('ACME AS SOON AS POSSIBLE', 'ACME LTD')).toBe('X AS SOON AS POSSIBLE');
  });

  it('leaves a word alone after a title, a person of that name', () => {
    for (const text of ['M. Quenneville called', 'Mrs Quenneville', 'Dr. Quenneville']) {
      expect(without(text, 'Quenneville SA')).toBe(text);
    }
    expect(without('Quenneville called', 'Quenneville SA')).toBe('X called');
    expect(without('Dear Quenneville team', 'Quenneville SA')).toBe('Dear X team');
  });

  it('leaves the words of a text that a company is named by', () => {
    for (const [name, text] of [
      ['Orange SA', 'an orange box, Orange box'],
      ['Total SE', 'Total 1 200 EUR'],
      ['Air SAS', 'Air filter'],
    ]) {
      expect(without(text, name)).toBe(text);
    }
  });
});

describe('saysACompany', () => {
  it.each([
    'Quorvath Reliures',
    'quorvath',
    'Lumiere Fictive SAS',
    'Global Quorvath',
    'Reliure 54',
  ])('reads a name no other text says: %s', (name) => expect(saysACompany(name)).toBe(true));

  it.each(['Global', 'Express', 'EXPRESS', 'Orange', 'SAP', 'IBM', 'Service Client', '3M', '--'])(
    'reads none in the words of any text, nor in three letters: %s',
    (name) => expect(saysACompany(name)).toBe(false),
  );
});

describe('asATextNames', () => {
  it('reads for a name of its own whatever its case, for one any text says as its record writes it', () => {
    expect(asATextNames('Quorvath Reliures SARL')).toEqual({ short: 'Quorvath Reliures' });
    expect(asATextNames('Quorvath')).toEqual({});
    expect(asATextNames('Company 7')).toEqual({});
    // Someone's own business, "MARIE MARTIN" in the signature of an email.
    expect(asATextNames('Marie Martin')).toEqual({});
    for (const name of ['Total', 'Express', 'GO', 'Service Client', 'Le Monde', 'Black Box']) {
      expect(asATextNames(name), name).toEqual({ asWritten: true });
    }
    // Its legal form is said nowhere else.
    expect(asATextNames('Total SE')).toEqual({});
    expect(asATextNames('Le Monde SAS')).toEqual({ short: 'Le Monde' });
  });
});
