/**
 * A last name alone in a text, every name in every sentence: whatever the
 * name, its language, the sentence around it and the hand that wrote it, it
 * does not stay in a text about its person, and the same words stay in any
 * other. Played whole, and not drawn: a pair that fails fails every time.
 */
import { describe, expect, it } from 'vitest';
import { lastNameReadsAs } from './lastNameAlone.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText } from './textRedaction.js';

const digest = (): string => 'b'.repeat(64);

/** Last names in the languages of the interface and transliterated ones: simple, with particles, joined, accented. */
const NAMES: readonly string[] = [
  ...['Lindqvist', 'Smith', 'Johnson', 'Ashcroft', "O'Brien", 'Parker-Bowles', 'MacLeod', 'McKay'],
  ...[
    'Dupont',
    'Lefèvre',
    'Quenneville',
    'Le Goff',
    'de la Fontenelle',
    'Dupond-Morel',
    "d'Estaing",
  ],
  ...['Müller', 'Köhler', 'Schmidt', 'von der Heide', 'Leutheusser-Weber', 'Groß-Lindau'],
  ...['García López', 'Muñoz', 'Fernández', 'Núñez', 'Ibáñez Gil', 'Ortega'],
  ...['Gonçalves', 'dos Santos Pereira', 'Magalhães', 'Teixeira', 'da Cunha'],
  ...['Satō', 'Tanaka', 'Watanabe', 'Ōkubo', 'Nguyễn', 'Tchaïkovski', 'Al-Rashid', 'Ben Youssef'],
  ...['Martin', 'Thomas', 'van den Broek', 'Kowalczyk', 'Çelik', 'Zhang', 'Papadopoulos'],
];

/** Last names that are a word, a town or a first name as well. */
const WORDS: readonly string[] = [
  ...['Rose', 'Petit', 'Paris', 'Young', 'Long', 'Klein', 'Costa', 'Rey', 'Price', 'Blanc'],
  ...[
    'Marchand',
    'Schwarz',
    'Stein',
    'Cruz',
    'Rocha',
    'Hill',
    'Winter',
    'König',
    'Leal',
    'de la Tour',
  ],
  ...['Page', 'Bravo', 'Santos', 'Boucher', 'Best', 'Lima', 'Sommer', 'Weiß', 'Boulanger'],
  ...['de los Ríos', 'Conceição', 'Groß', 'Le Grand'],
];

/** Sentences that call someone by a civility before their name, or after it. */
const WITH_A_CIVILITY: readonly string[] = [
  ...[
    'Mme * signale un colis perdu.',
    'Vu avec M. * hier',
    'Bonjour Mr *,',
    'Dossier de Mlle * clos',
  ],
  ...['Dear Ms *, your order shipped', 'Call Mrs. * tomorrow', 'Dr * confirmed', 'Miss * called'],
  ...['Frau * hat angerufen', 'Termin mit Herrn Dr. *', 'Prof. * wartet', 'Rückruf an Hr. *'],
  ...[
    'La Sra. * llamó',
    'Hablé con el Sr. * ayer',
    'Doña * pide un reembolso',
    'Con D.ª * el lunes',
  ],
  ...['O Sr. * ligou', 'Falei com a Senhora *', 'Senhor * pediu', 'Vu avec M. J.-P. * ce matin'],
  ...['*様から電話がありました', '*さんに連絡', 'Met with *-san today', 'M. et Mme * rappellent'],
  ...['<p>Mme <b>*</b> rappelle</p>', '<li>Mr&nbsp;*</li><li>ok</li>', 'MM. Arbor et * absents'],
  ...['colis, retard, Mme *, facture', 'Me *, avocate', 'the family of Mr. *: two parcels'],
];

/** Sentences that say someone by their last name alone, with its capital. */
const WITHOUT_ONE: readonly string[] = [
  ...['Appel de * ce matin', 'Le colis de * est perdu', '* a rappelé', '* signale un retard'],
  ...['Rappeler * demain', 'Contact : *', 'Ask * about the invoice', '* called back', "*'s order"],
  ...['Arbor, *, Nilsen', 'SAV - * - relance', 'Wir haben * gestern erreicht', '* hat angerufen'],
  ...['Llamar a * mañana', '* llamó por la factura', 'Ligar para * amanhã', '* ligou de novo'],
  ...['<ul><li>*</li><li>ok</li></ul>', '<p>Vu avec <i>*</i> hier</p>', 'Bonjour,\n*\nmerci'],
];

/** Sentences that hold a last name that is no word, whatever its case. */
const IN_ANY_CASE: readonly string[] = [
  ...['* a rappelé', 'dossier *', 'facture_*.pdf', 'relance * urgente', 'account of *, renewal'],
  ...['parcel for * lost', 'neue adresse von *', 'pedido de * pendiente', '* prefers mail'],
];

const HANDS: ReadonlyArray<(name: string) => string> = [
  (name) => name,
  (name) => name.toUpperCase(),
  (name) => name.normalize('NFD').replace(/\p{M}/gu, ''),
];

const HER = '003000000000001AAA';
const OTHER = '003000000000002AAA';

/** A run that writes "Xx Zz" for whoever has the name, and what a text of a record becomes in it. */
function read(last: string, text: string, about?: string): string {
  const names = new RunNames();
  names.addPerson({ id: HER, first: 'Qwerty', last }, () => ({ first: 'Xx', last: 'Zz' }));
  const around = names.around({ Id: '500000000000001AAA', ContactId: about });
  const long = redactText(text, { names: around, digest });
  if (!text.includes('<')) expect(redactShortText(text, { names: around, digest })).toBe(long);
  return long;
}

const words = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .split(/[^\p{L}]+/u);

/** Every sentence with every name, written by each hand, that does not become what it is to. */
function failing(
  names: readonly string[],
  sentences: readonly string[],
  hands: ReadonlyArray<(name: string) => string>,
  about: ReadonlyArray<string | undefined>,
  becomes: 'replaced' | 'kept' = 'replaced',
): string[] {
  const wrong: string[] = [];
  for (const last of names) {
    for (const sentence of sentences) {
      for (const text of new Set(hands.map((hand) => sentence.replace('*', hand(last))))) {
        for (const id of about) {
          const written = read(last, text, id);
          const expected = becomes === 'kept' ? text : sentence.replace('*', 'Zz');
          if (written !== expected) wrong.push(`${last}: ${text} -> ${written}`);
        }
      }
    }
  }
  return wrong;
}

const lower = (name: string): string => name.toLowerCase();

describe('a last name alone, in every sentence', () => {
  it('is replaced after a civility, whatever word it is, in a text about its person', () => {
    expect(failing([...NAMES, ...WORDS], WITH_A_CIVILITY, HANDS, [HER])).toEqual([]);
    // "Miss" and "Me" are words as well: they want a capital after them.
    const sure = WITH_A_CIVILITY.filter((sentence) => !/\b(?:Miss|Me) /.test(sentence));
    expect(failing([...NAMES, ...WORDS], sure, [lower], [HER])).toEqual([]);
  });

  it('is replaced after a civility in a text about someone else, or about no one', () => {
    const sentences = WITH_A_CIVILITY.filter((sentence) => !sentence.startsWith('Me '));
    expect(failing([...NAMES, ...WORDS], sentences, HANDS, [OTHER, undefined])).toEqual([]);
    expect(failing(NAMES, ['Me *, avocate'], HANDS, [OTHER])).toEqual([]);
  });

  it('is replaced with its capital without a civility in a text about its person', () => {
    expect(failing([...NAMES, ...WORDS], WITHOUT_ONE, HANDS, [HER])).toEqual([]);
  });

  it('is replaced in a text all in capitals', () => {
    const upper = [(name: string): string => name.toUpperCase()];
    const sentences = [
      ...['COLIS DE * PERDU', 'RELANCE * URGENTE', 'PARCEL FOR * LOST', '* A RAPPELÉ'],
    ];
    expect(failing([...NAMES, ...WORDS], sentences, upper, [HER])).toEqual([]);
  });

  it('is replaced whatever its case where it is no word, in a text about its person', () => {
    const read = (name: string): string => lastNameReadsAs(words(name).filter(Boolean));
    expect(NAMES.filter((name) => read(name) !== 'name')).toEqual([]);
    expect(WORDS.filter((name) => read(name) === 'name')).toEqual([]);
    expect(failing(NAMES, IN_ANY_CASE, [...HANDS, lower], [HER])).toEqual([]);
  });

  it('is replaced after a civility with the "s" of a possession, whatever word it is', () => {
    const owned = [
      ...['Frau *s Paket', 'Herr *s hat', 'Dr. *s Vertrag ist da', 'Mrs. *s order', 'Mr *s'],
      ...['<p>Frau <b>*s</b> Paket</p>'],
    ];
    const wrong: string[] = [];
    // One that ends with an "s" takes no other: "Herr Thomas"
    for (const last of ['Martin', 'Klein', 'Long', 'Petit', 'Rose', 'Berger', 'Winter']) {
      for (const sentence of owned) {
        for (const name of [last, last.toUpperCase()]) {
          const text = sentence.replace('*', name);
          const written = read(last, text, HER);
          if (written !== sentence.replace('*', 'Zz')) wrong.push(`${text} -> ${written}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('stays without a civility in a text about someone else, or about no one', () => {
    const sentences = [...WITHOUT_ONE, ...IN_ANY_CASE];
    const about = [OTHER, undefined];
    expect(failing([...NAMES, ...WORDS], sentences, [...HANDS, lower], about, 'kept')).toEqual([]);
  });

  const ORDINARY: readonly string[] = [
    ...['the rose garden', 'Rose garden, first floor', 'a long call with the client', 'Long call'],
    ...[
      'Paris office',
      'The Paris office is closed',
      'petit colis',
      'Petit colis abîmé',
      'PETIT COLIS',
    ],
    ...['a young team', 'Young team, 24 hr long shift', 'miss long delays', 'Call me long before'],
    ...['ein klein wenig', 'Klein, aber fein', 'Kleine Pakete', 'el rey del pollo', 'Rey del sur'],
    ...['la costa del sol', 'Costa rica', 'a costa do cliente', 'Um leal amigo', 'price list'],
    ...[
      'Price to confirm',
      'Page 3 of the quote',
      'best price',
      'Best regards',
      'Best price on hill 4',
    ],
    ...['la tour de contrôle', 'Tour de France', 'un marchand de vin', 'Le petit marchand blanc'],
    ...['der schwarze Stein', 'Ein Stein im Schuh', 'Im Winter', 'winter tyres', 'Winter tyres'],
    ...[
      'une page blanche',
      'le boulanger du coin',
      'la cruz roja',
      'Cruz roja',
      'uma rocha',
      'Bravo !',
    ],
    ...['5 m. long', 'option M long sleeves', 'taille M Petit modèle', '<p>Petit <b>colis</b></p>'],
    ...[
      'Me, Rose and Paul agree',
      'Send me rose petals',
      'don petit',
      'Long-term lease',
      'as long as',
    ],
    ...['Lima, 12 May', 'Santos FC', 'Ser leal', 'ein König ohne Land', 'Der König', 'sommer sale'],
  ];

  it('leaves the ordinary words of a text about someone else', () => {
    expect(failing(WORDS, ORDINARY, [lower], [OTHER, undefined], 'kept')).toEqual([]);
    // Every one of them in one run, each looked for in each text.
    const names = new RunNames();
    WORDS.forEach((last, at) =>
      names.addPerson({ id: `003${String(at).padStart(15, '0')}`, first: 'Qwerty', last }, () => ({
        first: 'Xx',
        last: 'Zz',
      })),
    );
    for (const text of ORDINARY) {
      expect(redactText(text, { names: names.around({ ContactId: OTHER }), digest })).toBe(text);
    }
  });

  it('leaves in a text about its person the same words in lower case, or first of their sentence', () => {
    for (const [last, text] of [
      ['Rose', 'the rose garden was closed'],
      ['Long', 'It was a long call, as long as the last one'],
      ['Long', 'Long call with the client'],
      ['Petit', 'Un petit colis, puis un autre petit colis'],
      ['Petit', 'Petit colis abîmé. Petit retard.'],
      ['PETIT', 'PETIT COLIS ABÎMÉ'],
      ['Young', 'She leads a young team'],
      ['Klein', 'Ein klein wenig Geduld'],
      ['Costa', 'Todo a costa do cliente'],
      ['Rey', 'Como un rey'],
      ['Price', 'Price to confirm, best price'],
      ['Page', 'Voir Page 3 et la page 4'],
      ['May', 'Due in May, or on May 5'],
      ['de la Tour', 'Vu du haut de la tour'],
      ['Le', 'Le colis est perdu, le client attend'],
    ]) {
      expect(read(last, text, HER), last).toBe(text);
    }
  });
});
