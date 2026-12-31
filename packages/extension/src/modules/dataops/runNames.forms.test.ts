/**
 * The forms a text writes the name of someone of the run in, each played as
 * the run replaces it, in a long text and in one of a line, and as a
 * verification looks for it: what the one replaces, the other finds, and what
 * is left to a sentence neither touches.
 */
import { describe, expect, it } from 'vitest';
import { PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { withOwnNames } from './ownNames.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { knownValuesLeftIn, namesCompany, redactText } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);

/** The people of a run, `Alex Ashbury` and those after written for them in their order. */
const WRITTEN = [
  ['Alex', 'Ashbury'],
  ['Blair', 'Birchwood'],
  ['Casey', 'Cranmore'],
  ['Drew', 'Dunmere'],
  ['Emery', 'Eastlake'],
  ['Flynn', 'Fairburn'],
  ['Gale', 'Garrick'],
  ['Harper', 'Holloway'],
] as const;

type Person = readonly [first: string | null, last: string, middle?: string];
const idOf = (nth: number): string => `003${String(nth).padStart(12, '0')}AAA`;

/** Whom a text is about: the nth person of the run, or a contact who is none of them. */
const about = (nth?: number): Record<string, unknown> => ({
  Id: '500000000000001AAA',
  ContactId: nth === undefined ? '003000000000999AAA' : idOf(nth),
});

function running(people: readonly Person[]) {
  const names = new RunNames();
  const held = new PeopleOfTheRun(true);
  for (const [nth, [first, last, middle]] of people.entries()) {
    const [firstWritten, lastWritten] = WRITTEN[nth]!;
    names.addPerson({ id: idOf(nth), first, last, middle }, () => ({
      first: first === null ? null : firstWritten,
      last: lastWritten,
    }));
    held.addPerson(idOf(nth), first, last);
  }
  return {
    /** What a text becomes, in a run that anonymizes everything. */
    read: (text: string, nth?: number): string => {
      const options = { names: names.around(about(nth)), digest, machines: true };
      const written = redactText(text, options);
      expect(redactShortText(text, options)).toBe(written);
      return written;
    },
    /** The names a verification finds in a text, and those it gives to read again. */
    found: (text: string, nth?: number): string[] => [...held.foundIn(text, about(nth))],
    doubts: (text: string, nth?: number): string[] => [...held.doubtsIn(text, about(nth))],
  };
}

describe('a whole name typed as a last name, the first name empty', () => {
  const { read, found } = running([
    [null, 'Edgar Quillon'],
    [null, 'Zelmira Quorvath'],
    [null, 'Le Goff'],
    [null, 'Service Client'],
    [null, 'Acme Industries'],
    [null, 'Rose Garden'],
  ]);

  it.each([
    ['Appel de Edgar Quillon ce matin.', 'Appel de Ashbury ce matin.'],
    ['RE: Edgar Quillon', 'RE: Ashbury'],
    ['Quillon Edgar', 'Ashbury'],
    ['seen with zelmira quorvath', 'seen with Birchwood'],
  ])('is replaced in the text of another record, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('is replaced in the texts about them by either of its words, as it was', () => {
    expect(read('Edgar called, then Mr Quillon.', 0)).toBe('Ashbury called, then Mr Ashbury.');
  });

  it.each([
    'Edgar called, and so did Quillon.',
    'Le Goff a rappelé',
    'The Service Client is closed',
    'Order for Acme Industries',
    'Meet at the Rose Garden at noon',
  ])('leaves what is a last name, a service, a company or a place: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });
});

describe('a first name beside a last name shorter or longer than the one held', () => {
  const { read, found, doubts } = running([
    ['Lucía', 'Ferrándiz Oquendo'],
    ['Otis', 'Brannock Jr.'],
    ['Paula', 'Wexforde (left company)'],
    ['Lionel', 'Trevanion - DO NOT CALL'],
    ['Hélène', 'Marchadier née Poulain'],
    ['Johannes', 'van der Hoeven'],
    ['Zélie', 'de La Tour-Kervran'],
    ['Robert', 'Kesselring'],
  ]);

  it.each([
    ['Llamada de Lucía Ferrándiz esta mañana.', 'Llamada de Alex Ashbury esta mañana.'],
    ['OQUENDO Lucía', 'Ashbury Alex'],
    ['Otis Brannock called.', 'Blair Birchwood called.'],
    ['Paula Wexforde called.', 'Casey Cranmore called.'],
    ['Lionel Trevanion called', 'Drew Dunmere called'],
    ['Hélène Marchadier, puis Hélène Poulain', 'Emery Eastlake, puis Emery Eastlake'],
    ['RE: Johannes Hoeven', 'RE: Flynn Fairburn'],
    ['Johannes vd Hoeven called', 'Flynn Fairburn called'],
    ['Johannes v.d. Hoeven called', 'Flynn Fairburn called'],
    ['zélie kervran a rappelé', 'Gale Garrick a rappelé'],
    ['Vu Zélie La Tour', 'Vu Gale Garrick'],
    ['Robert Kesselring-Hahn called', 'Harper Holloway called'],
    ['First name: Lucía\nLast name: Ferrándiz', 'First name: Alex\nLast name: Ashbury'],
    ['https://people.example/in/johannes-hoeven', 'https://people.example/in/Flynn-Fairburn'],
  ])('is replaced in the text of another record, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('is left to be read again where its words are those of a sentence', () => {
    expect(read('demander à zélie tour et détour')).toBe('demander à zélie tour et détour');
    expect(doubts('demander à zélie tour et détour')).not.toEqual([]);
  });

  it.each([
    'Paula left company in May',
    'Ferrándiz called, Hoeven too',
    'Order for Lucía, Oquendo street',
    'Robert Kesselmann called',
    'Mrs Poulain called',
  ])('leaves the last name alone, and any other: %s', (text) => {
    expect(read(text)).toBe(text.replace('Mrs Poulain', 'Mrs Eastlake'));
  });

  it('takes whom the text is about, of two people who may be written alike', () => {
    const two = running([
      ['Lucía', 'Ferrándiz Oquendo'],
      ['Lucía', 'Ferrándiz Marín'],
    ]);
    expect(two.read('Lucía Ferrándiz called', 1)).toBe('Blair Birchwood called');
    expect(two.read('Lucía Ferrándiz called')).toBe('Alex Ashbury called');
  });

  it('is read as it always was by the rules someone wrote', () => {
    const names = new RunNames();
    names.addPerson({ id: idOf(0), first: 'Lucía', last: 'Ferrándiz Oquendo' }, () => ({
      first: 'Alex',
      last: 'Ashbury',
    }));
    const text = 'Lucía Ferrándiz called';
    expect(redactText(text, { names: names.around({}), digest })).toBe(text);
  });
});

describe('someone the record a text hangs on points at', () => {
  const CASE = '500000000000001AAA';
  const COMMENT = { Id: '00a000000000001AAA', ParentId: CASE };
  const names = new RunNames();
  const written = [
    ['Robert', 'Kesselring', 'Alex', 'Ashbury'],
    ['Robert', 'Oakhurst', 'Blair', 'Birchwood'],
    ['Imogen', 'Tresilian', 'Casey', 'Cranmore'],
  ] as const;
  for (const [nth, [first, last, ...as]] of written.entries()) {
    names.addPerson({ id: idOf(nth), first, last }, () => ({ first: as[0], last: as[1] }));
  }
  names.tie({ Id: CASE, ContactId: idOf(0) });
  names.tie({ Id: idOf(0), ReportsToId: idOf(2) });
  const read = (text: string, record: Record<string, unknown>): string =>
    redactText(text, { names: names.around(record), digest, machines: true });

  it('is someone the text is about', () => {
    expect(read('Robert injoignable, Kesselring sera rappelé demain', COMMENT)).toBe(
      'Alex injoignable, Ashbury sera rappelé demain',
    );
    expect(read('Call Robert', { Id: '00T000000000001AAA', WhatId: CASE })).toBe('Call Alex');
  });

  it('comes after whom the text points at itself', () => {
    const task = { Id: '00T000000000001AAA', WhatId: CASE, WhoId: idOf(1) };
    expect(read('Call Robert, then Kesselring', task)).toBe('Call Blair, then Ashbury');
  });

  it('is not followed past the record itself, nor through someone', () => {
    const next = { Id: '00U000000000001AAA', WhatId: '00a000000000001AAA' };
    names.tie(COMMENT);
    expect(read('Call Robert', next)).toBe('Call Robert');
    expect(read('Call Imogen', { Id: CASE, ContactId: idOf(0) })).toBe('Call Imogen');
    expect(read('Call Imogen', COMMENT)).toBe('Call Imogen');
  });

  it('leaves the text of a record that hangs on another', () => {
    names.tie({ Id: '500000000000002AAA', ContactId: idOf(2) });
    const other = { Id: '00a000000000002AAA', ParentId: '500000000000002AAA' };
    expect(read('Robert called', other)).toBe('Robert called');
  });
});

describe('a name of China or of Korea, its last name of one letter with the given one right after it', () => {
  const { read, found, doubts } = running([
    ['伟', '王'],
    ['민준', '김'],
    ['娜', '李'],
    ['小明', '张'],
    ['太郎', '森'],
    ['江', '张'],
    ['서연', '이'],
  ]);

  it.each<[number, string, string]>([
    [0, '客户王伟来电，要求退款。', '客户Ashbury Alex来电，要求退款。'],
    [0, '王伟 退款', 'Ashbury Alex 退款'],
    [0, '备注：王伟来电', '备注：Ashbury Alex来电'],
    [0, '王 伟', 'Ashbury Alex'],
    [0, '王伟先生', 'Ashbury Alex先生'],
    [1, '김민준 고객님 전화 요망', 'Birchwood Blair 고객님 전화 요망'],
    [1, '김민준님이 전화했습니다', 'Birchwood Blair님이 전화했습니다'],
    [1, '김 민준 고객', 'Birchwood Blair 고객'],
    [1, '담당 김 부장님, 김씨', '담당 Birchwood 부장님, Birchwood씨'],
    [2, '李娜说', 'Cranmore Casey说'],
    [3, '请联系张小明。', '请联系Dunmere Drew。'],
    [4, '森太郎から電話', 'Eastlake Emeryから電話'],
    [4, '森太郎様', 'Eastlake Emery様'],
  ])('is replaced on the records of person %i, and found there: %s', (nth, text, expected) => {
    expect(read(text, nth)).toBe(expected);
    expect(found(text, nth)).not.toEqual([]);
    expect(found(expected, nth)).toEqual([]);
  });

  it.each([
    [0, '国王酒店，王国，王先令'],
    [2, '李子和桃子'],
    // A district named as he is, a wood, a guest.
    [5, '上海张江区'],
    [4, '森林の写真'],
    [1, '김치 주문, 손님, 날씨'],
  ])('leaves what is no name on the records of person %i: %s', (nth, text) => {
    expect(read(text, nth)).toBe(text);
    expect(found(text, nth)).toEqual([]);
  });

  it('is their last name before a role, but for what says which one of a customer as often', () => {
    expect(read('김 부장님, 이서연 씨, 이씨')).toBe('Birchwood 부장님, Garrick Gale 씨, Garrick씨');
    expect(read('이 고객님 전화')).toBe('이 고객님 전화');
    expect(doubts('이 고객님 전화')).toHaveLength(1);
    expect(read('이 고객님 전화', 6)).toBe('Garrick 고객님 전화');
    expect(read('손님, 날씨, 아저씨')).toBe('손님, 날씨, 아저씨');
  });

  it.each(['客户王伟来电', '请联系张小明。', '森太郎から電話', '김민준에게 전화'])(
    'stays in the text of another record, for someone to read again: %s',
    (text) => {
      expect(read(text)).toBe(text);
      expect(found(text)).toEqual([]);
      expect(doubts(text)).toHaveLength(1);
    },
  );
});

describe('a letter that holds no accent, typed as a plain keyboard has it', () => {
  const { read, found } = running([
    ['Aylin', 'Yıldırım'],
    ['İbrahim', 'Yıldız'],
    ['Guðrún', 'Þórsdóttir'],
    ['Łukasz', 'Wiśniewski'],
    ['Għażżali', 'Ħaż-Żabbar'],
    ['Işıl', 'Ağaoğlu'],
    ['Əli', 'Məmmədov'],
    ['Ŋuyɛn', 'Ɖoŋgɔ'],
  ]);

  it.each([
    ['Aylin Yildirim called.', 'Alex Ashbury called.'],
    ['AYLIN YILDIRIM aradı.', 'Alex Ashbury aradı.'],
    ['Aylin Yıldırım aradı.', 'Alex Ashbury aradı.'],
    ['İBRAHİM YILDIZ aradı.', 'Blair Birchwood aradı.'],
    ['Ibrahim Yildiz called', 'Blair Birchwood called'],
    ['ibrahim yıldız', 'Blair Birchwood'],
    ['Gudrun Thorsdottir called', 'Casey Cranmore called'],
    ['GUÐRÚN ÞÓRSDÓTTIR', 'Casey Cranmore'],
    ['Lukasz Wisniewski dzwonił', 'Drew Dunmere dzwonił'],
    ['Ghazzali Haz-Zabbar called', 'Emery Eastlake called'],
    ['ISIL AGAOGLU', 'Flynn Fairburn'],
    ['Eli Memmedov called', 'Gale Garrick called'],
    ['Nuyen Dongo called', 'Harper Holloway called'],
    ['Mr Yildirim called', 'Mr Ashbury called'],
  ])('is found in the text of another record: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('is found alone in the texts about their person, with the initial of the first name', () => {
    expect(read('ISIL aradı', 5)).toBe('Flynn aradı');
    expect(read('Yildirim called back', 0)).toBe('Ashbury called back');
    expect(read('Ł. Wiśniewski, L. Wisniewski', 3)).toBe('D. Dunmere, D. Dunmere');
  });

  it.each([
    'Yildiz Teknik ilan etti.',
    'Mount Eli trail map',
    'Aylin Yildirimoglu called',
    'the Dongo river',
  ])('leaves what is no name of theirs: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });
});

describe('what a record does not hold between the two names of someone', () => {
  const { read, found, doubts } = running([
    ['Robert', 'Kesselring'],
    ['Владимир', 'Зуев'],
    ['May', 'Price'],
    ['Marie', 'Dupont'],
    ['Marie', 'Martin'],
    ['Anne', 'Halvorsen', 'Sofie'],
  ]);

  it.each([
    ['Robert "Bob" Kesselring called.', 'Alex Ashbury called.'],
    ['Robert (Bob) Kesselring', 'Alex Ashbury'],
    ['Robert « Bob » Kesselring', 'Alex Ashbury'],
    ['Robert \u201cBig Bob\u201d Kesselring', 'Alex Ashbury'],
    ["Robert 'Bob' Kesselring called", 'Alex Ashbury called'],
    ['Robert John "Bob" Kesselring', 'Alex Ashbury'],
    ['Robert John Kesselring called.', 'Alex Ashbury called.'],
    ['Robert Jean-Paul Kesselring', 'Alex Ashbury'],
    ['Robert J. K. Kesselring', 'Alex Ashbury'],
    ['robert john kesselring', 'Alex Ashbury'],
    ['ROBERT JOHN KESSELRING', 'Alex Ashbury'],
    ['Robert Lindqvist Kesselring', 'Alex Ashbury'],
    ['Robert von Kesselring', 'Alex Ashbury'],
    ['Robert van der Kesselring', 'Alex Ashbury'],
    ['Robert Hahn-Kesselring called', 'Alex Ashbury called'],
    ['Звонил Владимир Иванович Зуев.', 'Звонил Blair Birchwood.'],
    ['Зуев Владимир Иванович', 'Birchwood Blair'],
    ['May Charlotte Price called', 'Casey Cranmore called'],
    ['Marie Zoé Dupont', 'Drew Dunmere'],
    ['Anne Sofie Halvorsen, Anne Karin Halvorsen', 'Flynn Fairburn, Flynn Fairburn'],
  ])('goes with them, and is found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  // An order number, a role, a state: the text says them, and no one is called so.
  it.each([
    ['Robert (order 4417) Kesselring called', 'Alex (order 4417) Ashbury called'],
    ['Robert (4417) Kesselring', 'Alex (4417) Ashbury'],
    ['Robert [order 4417] Kesselring', 'Alex [order 4417] Ashbury'],
    ['Robert "4417" Kesselring', 'Alex "4417" Ashbury'],
    ['Robert "Client" Kesselring', 'Alex "Client" Ashbury'],
    ['Robert (client) Kesselring', 'Alex (client) Ashbury'],
    ['Robert (Manager) Kesselring', 'Alex (Manager) Ashbury'],
    ['Robert (Absent) Kesselring', 'Alex (Absent) Ashbury'],
    ['ROBERT (ABSENT) KESSELRING', 'Alex (ABSENT) Ashbury'],
    ['Robert (VIP) Kesselring', 'Alex (VIP) Ashbury'],
    ['Robert (he/him) Kesselring', 'Alex (he/him) Ashbury'],
    ['Robert (on leave) Kesselring', 'Alex (on leave) Ashbury'],
    ['Robert (Monday) Kesselring', 'Alex (Monday) Ashbury'],
    ['Robert (Paris) Kesselring', 'Alex (Paris) Ashbury'],
    [
      'Robert (away until the end of next week) Kesselring',
      'Alex (away until the end of next week) Ashbury',
    ],
    ['Robert (order 4417, urgent) Kesselring', 'Alex (order 4417, urgent) Ashbury'],
    ['Marie (malade) Dupont (présente)', 'Drew (malade) Dunmere (présente)'],
    ['Robert (order\n4417) Kesselring', 'Alex (order\n4417) Ashbury'],
    ['Robert (rk@acme.example) Kesselring', 'Alex (redacted-aaaaaaaa@example.invalid) Ashbury'],
    ['Robert John (absent) Kesselring', 'Alex (absent) Ashbury'],
    ['Robert (vu avec Marie Dupont) Kesselring', 'Alex (vu avec Drew Dunmere) Ashbury'],
    ['Владимир (заявка 4417) Зуев', 'Blair (заявка 4417) Birchwood'],
  ])('keeps in its brackets what is no nickname: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each([
    ['Robert (bobby) Kesselring', 'Alex Ashbury'],
    ['Robert (née Hahn) Kesselring', 'Alex Ashbury'],
    ['Robert "the boss" Kesselring', 'Alex Ashbury'],
    ['ROBERT (BOB) KESSELRING', 'Alex Ashbury'],
    ['Marie (DURAND) Dupont', 'Drew Dunmere'],
    ['Владимир (Вова) Зуев', 'Blair Birchwood'],
  ])('and takes a nickname with them: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it('is the name of their father after their first name, on their own records', () => {
    expect(read('Владимир Иванович звонил', 1)).toBe('Blair звонил');
    expect(read('Владимир Иванович звонил')).toBe('Владимир Иванович звонил');
  });

  it.each([
    'Robert called Kesselring',
    'Robert and Kesselring',
    'ROBERT ET KESSELRING',
    'Robert, John Kesselring',
    'Robert\nJohn Kesselring',
    'Robert met with Mr Quorvath (Kesselring)',
    'Robert (order 4417)\nKesselring',
    'Robert (order 4417), Kesselring',
    'In May the new price list',
    'may (new) price',
    'Marie et Paul Dupont',
  ])('leaves two names that nothing says are one person’s: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });

  it.each([
    'May Special Price',
    'ROBERT CALLED KESSELRING',
    'May (new) Price list',
    'May (order 4417) price',
  ])('lists for someone to read again what may be words: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(doubts(text)).toHaveLength(1);
  });

  it('takes whoever the run holds before what may be someone’s middle name', () => {
    expect(read('Marie Martin Dupont')).toBe('Emery Eastlake Dupont');
    expect(read('DUPONT Marie of Marie Martin')).toBe('Dunmere Drew of Emery Eastlake');
  });

  it('is left with them by the rules someone wrote', () => {
    const names = new RunNames();
    for (const [nth, [first, last]] of [
      ['Robert', 'Kesselring'],
      ['Владимир', 'Зуев'],
    ].entries()) {
      names.addPerson({ id: idOf(nth), first, last }, () => ({ first: 'Alex', last: 'Ashbury' }));
    }
    for (const text of ['Robert "Bob" Kesselring', 'Robert John Kesselring', 'Владимир Иванович']) {
      expect(redactText(text, { names: names.around({}), digest })).toBe(text);
    }
    const own = { names: names.around(about(1)), digest };
    expect(redactText('Владимир Иванович звонил', own)).toBe('Alex Иванович звонил');
  });
});

describe('a name in what a payload escapes', () => {
  const { read, found } = running([
    ['Robert', 'Kesselring'],
    ['Éloïse', 'Vasseur'],
    ['Nathan', 'Oakhurst'],
  ]);

  it.each([
    [
      String.raw`{"body":"Hello,\nRobert Kesselring called."}`,
      String.raw`{"body":"Hello,\nAlex Ashbury called."}`,
    ],
    [String.raw`Hello,\nRobert Kesselring called.`, String.raw`Hello,\nAlex Ashbury called.`],
    [String.raw`Note:\tRobert Kesselring\r\ncalled`, String.raw`Note:\tAlex Ashbury\r\ncalled`],
    [String.raw`called\nRobert\nKesselring`, String.raw`called\nAlex\nAshbury`],
    [
      String.raw`{"log":"{\"body\":\"signed\\nrobert kesselring\"}"}`,
      String.raw`{"log":"{\"body\":\"signed\\nAlex Ashbury\"}"}`,
    ],
    [String.raw`{"name":"\u00c9lo\u00efse Vasseur"}`, '{"name":"Blair Birchwood"}'],
    [
      String.raw`{"by":"Nathan Oakhurst","a":"\u00e9t\u00e9"}`,
      String.raw`{"by":"Casey Cranmore","a":"\u00e9t\u00e9"}`,
    ],
  ])('is read as the letters it stands for: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('is read on their own records, where each half stayed by itself', () => {
    expect(read(String.raw`{"body":"Hello,\nRobert called."}`, 0)).toBe(
      String.raw`{"body":"Hello,\nAlex called."}`,
    );
  });

  it.each([
    [String.raw`ACME\nathan oakhurst`, String.raw`ACME\Casey Cranmore`],
    [String.raw`C:\temp\robert kesselring\notes.txt`, String.raw`C:\temp\Alex Ashbury\notes.txt`],
    [String.raw`\\nas\robert kesselring`, String.raw`\\nas\Alex Ashbury`],
    [String.raw`C:\nathan oakhurst`, String.raw`C:\Casey Cranmore`],
  ])('leaves a path and a login the backslash they are written with: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });
});

describe('a name a number or a word stands against', () => {
  const { read, found } = running([
    ['Robert', 'Kesselring'],
    ['Paul', 'Martin'],
    ['Donald', 'Duck'],
    ['Rose', 'Garden'],
  ]);

  it.each([
    ['Dossier n°12Robert Kesselring', 'Dossier n°12Alex Ashbury'],
    ['Robert Kesselring12/04', 'Alex Ashbury12/04'],
    ['ClientRobert Kesselring', 'ClientAlex Ashbury'],
    ['Robert KesselringClient depuis 2020', 'Alex AshburyClient depuis 2020'],
    ['ref12ROBERT KESSELRING', 'ref12Alex Ashbury'],
    ['CLIENTRobert Kesselring', 'CLIENTAlex Ashbury'],
  ])('is found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('is found by the number a phone ends on', () => {
    expect(read('Tél0612345678Robert Kesselring')).toMatch(/^Tél.*Alex Ashbury$/);
    expect(read('Robert12/04, vu', 0)).toBe('Alex12/04, vu');
  });

  it.each([
    'JeanPaul Martin called',
    'McDonald Duck',
    'LeRobert Kesselring',
    'Robert12 Kesselberg',
    'RobertHalf, KesselringGroup',
    'A4Rose5 garden',
  ])('is not, within the name of another: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });

  it('is no name alone there, on their own records', () => {
    expect(read('RobertHalf, MartinGroup', 0)).toBe('RobertHalf, MartinGroup');
    expect(read('RobertKesselring12')).toBe('AlexAshbury12');
  });
});

describe('a first name alone in a script that has no capitals', () => {
  const { read, found, doubts } = running([
    ['محمد', 'الخطيب'],
    ['יעל', 'כהן'],
    ['美咲', '田中'],
    ['민준', '김'],
    ['小明', '王'],
    ['نور', 'الحسيني'],
    ['未来', '高橋'],
    ['지원', '박'],
  ]);

  it.each([
    ['اتصل محمد اليوم', 'اتصل Alex اليوم', 0],
    ['اجتماع مع محمد.', 'اجتماع مع Alex.', 0],
    ['התקשרה יעל', 'התקשרה Blair', 1],
    ['יעל, בבקשה לחזור אליי', 'Blair, בבקשה לחזור אליי', 1],
    ['美咲さんから電話。', 'Caseyさんから電話。', 2],
    ['美咲様', 'Casey様', 2],
    ['先日美咲と話した', '先日Caseyと話した', 2],
    ['민준 씨 전화 요망', 'Drew 씨 전화 요망', 3],
    ['민준이가 전화함', 'Drew이가 전화함', 3],
    ['어제 민준에게 메일 발송', '어제 Drew에게 메일 발송', 3],
    ['小明来电。请联系小明确认', 'Emery来电。请联系Emery确认', 4],
    // A word as well, beside what says someone.
    ['السيدة نور اتصلت', 'السيدة Flynn اتصلت', 5],
    ['未来さんから電話', 'Galeさんから電話', 6],
    ['지원 씨 전화 요망', 'Harper 씨 전화 요망', 7],
  ])('is replaced on the records about its person, and found there: %s', (text, expected, nth) => {
    expect(read(text, nth)).toBe(expected);
    expect(found(text, nth)).not.toEqual([]);
    expect(found(expected, nth)).toEqual([]);
    // Someone else of that name, elsewhere.
    expect(read(text)).toBe(text);
  });

  it.each([
    ['انقطع نور الغرفة', 5],
    ['未来の計画', 6],
    ['기술 지원 요청', 7],
    // The end of a word and the start of another.
    ['大小明确', 4],
  ])('is left to be read again where it is a word as well: %s', (text, nth) => {
    expect(read(text, nth)).toBe(text);
    expect(found(text, nth)).toEqual([]);
    expect(doubts(text, nth)).not.toEqual([]);
  });

  it.each([
    ['العنوان: شارع محمد، الرباط', 0],
    ['住所は美咲町3丁目', 2],
    ['민준영 고객 방문', 3],
    ['محمود اتصل', 0],
  ])('is no one’s in a place nor in another name: %s', (text, nth) => {
    expect(read(text, nth)).toBe(text);
    expect(found(text, nth)).toEqual([]);
    expect(doubts(text, nth)).toEqual([]);
  });

  it('is replaced again in the text of another record that named its person', () => {
    const named = '田中 美咲様より連絡。美咲様は不在';
    expect(read(named)).toBe('Cranmore Casey様より連絡。Casey様は不在');
    expect(read('田中美咲様より連絡。美咲様は不在')).toBe(
      'Cranmore Casey様より連絡。Casey様は不在',
    );
    expect(read('김민준님 문의. 민준님께 회신')).toBe('Dunmere Drew님 문의. Drew님께 회신');
  });

  it('is left by the rules someone wrote', () => {
    const names = new RunNames(undefined, false);
    names.addPerson({ id: idOf(0), first: '美咲', last: '田中' }, () => ({
      first: 'Alex',
      last: 'Ashbury',
    }));
    const { foundIn } = names.around(about(0));
    expect(foundIn('call 美咲 today', [], [], '', '', false)).toEqual([]);
  });
});

describe('a name with the ending of its role in the sentence, or a letter joined to it', () => {
  const { read, found, doubts } = running([
    ['Владимир', 'Зуев'],
    ['Łukasz', 'Wiśniewski'],
    ['Νίκος', 'Παπαδόπουλος'],
    ['יעל', 'כהן'],
    ['محمد', 'الخطيب'],
    ['Мария', 'Вишневская'],
    ['Marek', 'Nowak'],
    ['Анна', 'Кац'],
  ]);

  it.each([
    ['Письмо от Владимира Зуева.', 'Письмо от Alex Ashbury.'],
    ['Передать Зуеву Владимиру Ивановичу', 'Передать Ashbury Alex'],
    ['договор с Владимиром Ивановичем Зуевым', 'договор с Alex Ashbury'],
    ['Встреча с Марией Вишневской', 'Встреча с Flynn Fairburn'],
    ['Счёт для Анны Кац', 'Счёт для Harper Holloway'],
    ['Umowa dla Łukasza Wiśniewskiego.', 'Umowa dla Blair Birchwood.'],
    ['Spotkanie z Łukaszem Wiśniewskim', 'Spotkanie z Blair Birchwood'],
    ['Umowa dla Marka Nowaka', 'Umowa dla Gale Garrick'],
    ['Email του Νίκου Παπαδόπουλου', 'Email του Casey Cranmore'],
    ['Μίλησα με τον Νίκο Παπαδόπουλο', 'Μίλησα με τον Casey Cranmore'],
    ['להתקשר ליעל כהן', 'להתקשר לDrew Dunmere'],
    ['יָעֵל כֹּהֵן התקשרה', 'Drew Dunmere התקשרה'],
    ['شكوى من مُحَمَّد الخطيب', 'شكوى من Emery Eastlake'],
    ['رسالة لمحمد الخطيب', 'رسالة لEmery Eastlake'],
  ])('is replaced in the text of another record, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each([
    ['Позвонить Владимиру завтра', 'Позвонить Alex завтра', 0],
    ['Договор Зуева подписан', 'Договор Ashbury подписан', 0],
    ['Zadzwonić do Łukasza', 'Zadzwonić do Blair', 1],
    ['Sprawa Wiśniewskiego', 'Sprawa Birchwood', 1],
    ['Αίτημα Παπαδόπουλου', 'Αίτημα Cranmore', 2],
    ['נשלח ליעל', 'נשלח לDrew', 3],
    ['الرد للخطيب', 'الرد لEastlake', 4],
  ])('is replaced alone on the records about its person: %s', (text, expected, nth) => {
    expect(read(text, nth)).toBe(expected);
    expect(found(text, nth)).not.toEqual([]);
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });

  it('is replaced again in the text of another record that named its person', () => {
    expect(read('Письмо от Владимира Зуева. Владимиру ответить.')).toBe(
      'Письмо от Alex Ashbury. Alex ответить.',
    );
  });

  it('is left to be read again where it is a word as well, or two people', () => {
    expect(read('Marka: Toyota, zamówienie 12', 6)).toBe('Marka: Toyota, zamówienie 12');
    expect(doubts('Marka: Toyota, zamówienie 12', 6)).not.toEqual([]);
    expect(read('Владимир Зуеву не звонил')).toBe('Владимир Зуеву не звонил');
    expect(doubts('Владимир Зуеву не звонил')).not.toEqual([]);
  });

  it.each([
    'Встреча на улице Зуева',
    'Mark Nowakowski called about the Paula Martina account',
    'Владимирская область, Зуевский район',
    'הכהן הגדול',
  ])('leaves another name, a street and any other word: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(read(text, 0)).toBe(text);
    expect(found(text)).toEqual([]);
  });

  it('is left with its ending by the rules someone wrote', () => {
    const names = new RunNames(undefined, false);
    names.addPerson({ id: idOf(0), first: 'Владимир', last: 'Зуев' }, () => ({
      first: 'Alex',
      last: 'Ashbury',
    }));
    const { foundIn } = names.around(about(0));
    expect(foundIn('Письмо от Владимира Зуева.', [], [], '', '', false)).toEqual([]);
  });
});

describe('a name of Poland where the text writes no letter of its own', () => {
  const { read, found, doubts } = running([
    ['Jan', 'Nowak'],
    ['Piotr', 'Mazur'],
    ['Anna', 'Nowak'],
    ['Martin', 'Ross'],
    ['Krzysztof', 'Duda'],
  ]);

  it.each([
    ['Umowa dla Jana Nowaka', 'Umowa dla Alex Ashbury'],
    ['Rozmowa z Janem Nowakiem o zwrocie', 'Rozmowa z Alex Ashbury o zwrocie'],
    [
      'Faktura dla Piotra Mazura, prosze o kontakt',
      'Faktura dla Blair Birchwood, prosze o kontakt',
    ],
    // Nothing else says the language: the two halves do, ended alike.
    ['RE: Janem Nowakiem', 'RE: Alex Ashbury'],
    ['Call back about Piotra Mazura', 'Call back about Blair Birchwood'],
    ['Nowaka Jana', 'Ashbury Alex'],
    ['Zwrot od Krzysztofa Dudy', 'Zwrot od Emery Eastlake'],
  ])('is replaced in the text of anyone: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(read(text, 3)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('is replaced on their own record as well', () => {
    expect(read('Umowa dla Jana Nowaka', 0)).toBe('Umowa dla Alex Ashbury');
    expect(read('Umowa Nowaka', 0)).toBe('Umowa Ashbury');
  });

  it.each([
    // Of someone else, whom no ending makes of Martin Ross nor of Jan Nowak.
    'Martina Rossa called',
    'Jana Nowak called',
    'Jana Hahn and Nowak',
    'jana nowaka',
    'Der Nowak war nie da, Jana',
  ])('stays where it may be the name of another: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
    expect(doubts(text)).toEqual([]);
  });

  it.each([
    ['Anne Nowak called', undefined],
    ['Call Nowaka back', 0],
  ])('is listed to be read again where one half alone is ended: %s', (text, nth) => {
    expect(read(text, nth)).toBe(text);
    expect(found(text, nth)).toEqual([]);
    expect(doubts(text, nth)).not.toEqual([]);
  });

  it('is not looked for so in a run that holds no one of Poland', () => {
    const { read: other, doubts: left } = running([['Martin', 'Ross']]);
    expect(other('Umowa dla Martina Rossa')).toBe('Umowa dla Martina Rossa');
    expect(left('Umowa dla Martina Rossa')).toEqual([]);
  });
});

describe('the last name of anyone after a title', () => {
  const { read, found, doubts } = running([
    ['Robert', 'Kesselring'],
    ['Jan', 'Wiśniewski'],
    ['Пётр', 'Кузнецов'],
    ['Νίκος', 'Παπαδόπουλος'],
    ['İbrahim', 'Yıldırım'],
    ['Jana', 'Nováková'],
    ['Amy', 'Price'],
    ['Luc', 'Morgan'],
  ]);

  it.each([
    ['Capt. Kesselring called', 'Capt. Ashbury called'],
    ['Escalated to Col. Kesselring', 'Escalated to Col. Ashbury'],
    ['seen with Sgt Kesselring', 'seen with Sgt Ashbury'],
    ['Le capitaine Kesselring a signé', 'Le capitaine Ashbury a signé'],
    ['Termin bei Rechtsanwalt Kesselring', 'Termin bei Rechtsanwalt Ashbury'],
    ['Herr Dr. med. Kesselring', 'Herr Dr. med. Ashbury'],
    ['Reunión con el Lic. Kesselring', 'Reunión con el Lic. Ashbury'],
    ['Falei com o Eng. Kesselring', 'Falei com o Eng. Ashbury'],
    ['Ordine della sig.ra Kesselring', 'Ordine della sig.ra Ashbury'],
    ['Capt. Tor Kesselring called', 'Capt. [REDACTED] Ashbury called'],
    ['Pan Wiśniewski dzwonił', 'Pan Birchwood dzwonił'],
    ['Rozmowa z panem Wiśniewskim', 'Rozmowa z panem Birchwood'],
    ['p. Wiśniewski prosi o kontakt', 'p. Birchwood prosi o kontakt'],
    ['г-н Кузнецов звонил', 'г-н Cranmore звонил'],
    ['Письмо господину Кузнецову', 'Письмо господину Cranmore'],
    ['κ. Παπαδόπουλος', 'κ. Dunmere'],
    ['Ο κύριος Παπαδόπουλος τηλεφώνησε', 'Ο κύριος Dunmere τηλεφώνησε'],
    ['Sayın YILDIRIM, merhaba', 'Sayın Eastlake, merhaba'],
    ['Yıldırım Bey aradı', 'Eastlake Bey aradı'],
    ['paní Nováková volala', 'paní Fairburn volala'],
    ['Lt. Price signed', 'Lt. Garrick signed'],
    ['Le colonel Price a appelé', 'Le colonel Garrick a appelé'],
  ])('is replaced in the text of another record, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each([
    '12 avenue du Général Kesselring, Paris',
    'Place du Colonel Kesselring',
    'ul. Kapitana Kesselring 4',
    'Major-Kesselring-Straße 4',
    'General Price list 2026',
    'Major Price increase in May',
    'Col. Price, Col. Quantity',
    'Captain Morgan 70 cl',
    'non-stick pan Kesselring 28 cm',
    'see p. 12',
    'г. Москва, ул. Кузнецова',
  ])('leaves a street, a thing and a brand: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });

  it.each([
    'General Price called',
    'Coach Price will see you',
    'pan Kesselring volal',
    'г. Кузнецов',
  ])('is left to be read again where it may be a thing or a town: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(doubts(text)).not.toEqual([]);
  });

  it('is left after these titles by the rules someone wrote', () => {
    const names = new RunNames(undefined, false);
    names.addPerson({ id: idOf(0), first: 'Robert', last: 'Kesselring' }, () => ({
      first: 'Alex',
      last: 'Ashbury',
    }));
    const { foundIn } = names.around(about());
    expect(foundIn('Capt. Kesselring called', [], [], '', '', false)).toEqual([]);
    expect(foundIn('Mr Kesselring called', [], [], '', '', false)).toHaveLength(1);
  });
});

describe('a last name written without its apostrophe or its space, or with one its record has not', () => {
  const { read, found } = running([
    ['Sean', "O'Rourke"],
    ['Fiona', 'Mac Giolla'],
    ['Anne', 'De La Tourette'],
    ['Pat', 'OHanlon'],
    ['Luca', "D'Agostini"],
    ['Tim', 'De Long'],
  ]);

  it.each([
    ['Mr ORourke called', 'Mr Ashbury called'],
    ['MR OROURKE CALLED', 'MR Ashbury CALLED'],
    ['Sean ORourke called', 'Alex Ashbury called'],
    ['Mr MacGiolla', 'Mr Birchwood'],
    ['Mme Delatourette a appelé', 'Mme Cranmore a appelé'],
    ["Mr O'Hanlon called", 'Mr Dunmere called'],
    ["Pat O'Hanlon called", 'Drew Dunmere called'],
    ['Sig. Dagostini', 'Sig. Eastlake'],
  ])('is replaced in the text of another record, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each([
    ['ORourke rang back', 'Ashbury rang back', 0],
    ['orourke_contract.pdf', 'ashbury_contract.pdf', 0],
    ['MacGiolla file', 'Birchwood file', 1],
    ["Letter from O'Hanlon", 'Letter from Dunmere', 3],
  ])('is replaced alone on the records about its person: %s', (text, expected, nth) => {
    expect(read(text, nth).toLowerCase()).toBe(expected.toLowerCase());
    expect(found(text, nth)).not.toEqual([]);
    expect(read(text)).toBe(text);
  });

  it.each([
    'Mr Delongeville called',
    'the delong setting',
    'the rourke case',
    'Mac Mini and Giolla',
  ])('leaves another name and any other word: %s', (text) => {
    expect(read(text)).toBe(text);
  });
});

describe('the first name of a couple', () => {
  const { read, found } = running([
    ['Odile & Marc', 'Vasseur'],
    ['Jean et Anne', 'Kervran'],
    ['Will and May', 'Quorvath'],
    ['Jean Marc', 'Loubet'],
    ['Research & Development', 'Brannock'],
  ]);

  it.each([
    ['Odile Vasseur a appelé', 'Alex Ashbury a appelé'],
    ['Vu avec Marc Vasseur', 'Vu avec Alex Ashbury'],
    ['Odile et Marc Vasseur sont venus', 'Alex Ashbury sont venus'],
    ['Marc & Odile Vasseur', 'Alex Ashbury'],
    ['Vasseur Odile', 'Ashbury Alex'],
    ['Courrier de Jean & Anne Kervran', 'Courrier de Blair Birchwood'],
  ])('is replaced beside their last name in any text, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each([
    ['Odile a appelé', 'Alex a appelé', 0],
    ['Rappeler Marc demain', 'Rappeler Alex demain', 0],
    ['Odile et Marc sont venus', 'Alex sont venus', 0],
    ['Bonjour Anne,', 'Bonjour Blair,', 1],
  ])('is replaced alone on the records about them: %s', (text, expected, nth) => {
    expect(read(text, nth)).toBe(expected);
    expect(found(text, nth)).not.toEqual([]);
    expect(read(text)).toBe(text);
  });

  it('is read of a name held whole, that of whoever wrote in among them', () => {
    const names = new RunNames();
    const written = (): string => 'Alex Ashbury';
    names.addSender(['500000000000001AAA'], 'Odile & Marc Vasseur', written);
    names.addWhole('500000000000001AAA', 'Capt. Robert Kesselring', () => 'Blair Birchwood');
    const options = { names: names.around(about()), digest, machines: true };
    expect(redactText('Marc a appelé, Odile Vasseur aussi', options)).toBe(
      'Alex a appelé, Alex Ashbury aussi',
    );
    expect(redactText('Robert Kesselring called', options)).toBe('Blair Birchwood called');
  });

  it('leaves the half of a name of two words, a service and the words they also are', () => {
    expect(read('Marc a appelé', 3)).toBe('Marc a appelé');
    expect(read('The development of the site', 4)).toBe('The development of the site');
    expect(read('It will arrive in May 2026', 2)).toBe('It will arrive in May 2026');
  });
});

describe('a name in an address, a header or a page as a text keeps them', () => {
  const { read, found } = running([
    ['Robert', 'Kesselring'],
    ['Rose', 'Price'],
  ]);

  it.each([
    ['https://x.example/?email=rkesselring', 'https://x.example/?email=aashbury'],
    ['https://x.example/?to=rkesselring&n=2', 'https://x.example/?to=aashbury&n=2'],
    ['skype: rkesselring', 'skype: aashbury'],
    ['Slack rkesselring, GitHub: rkesselring42', 'Slack aashbury, GitHub: aashbury42'],
    ['linkedin.com/in/robert-kesselring-42', 'linkedin.com/in/Alex-Ashbury-42'],
    ['see linkedin.com/in/rkesselring.', 'see linkedin.com/in/aashbury.'],
    ['github.com/rkesselring', 'github.com/aashbury'],
    ['acme.example/robert-kesselring, then', 'acme.example/Alex-Ashbury, then'],
    [
      '&lt;b&gt;Robert&lt;/b&gt; &lt;i&gt;Kesselring&lt;/i&gt;',
      '&lt;b&gt;Alex&lt;/b&gt; &lt;i&gt;Ashbury&lt;/i&gt;',
    ],
    [
      String.raw`{"body":"\u003cb\u003eRobert\u003c/b\u003e \u003ci\u003eKesselring\u003c/i\u003e"}`,
      String.raw`{"body":"\u003cb\u003eAlex\u003c/b\u003e \u003ci\u003eAshbury\u003c/i\u003e"}`,
    ],
    [
      '&lt;p title="x"&gt;Mme &lt;b&gt;Kesselring&lt;/b&gt;',
      '&lt;p title="x"&gt;Mme &lt;b&gt;Ashbury&lt;/b&gt;',
    ],
    ['<p>Robert<sup>1</sup> Kesselring</p>', '<p>Alex<sup>1</sup> Ashbury</p>'],
    ['&lt;Robert Kesselring&gt; wrote', '&lt;Alex Ashbury&gt; wrote'],
    ['Robert¹ Kesselring', 'Alex¹ Ashbury'],
    ['KESSELRING2, Robert', 'Ashbury2, Alex'],
    [
      "filename*0*=UTF-8''Robert; filename*1*=%20Kesselring.pdf",
      "filename*0*=UTF-8''Alex%20Ashbury; filename*1*=.pdf",
    ],
    ['name*0="Robert Kes";\r\n name*1="selring.pdf"', 'name*0="Alex Ashbury";\r\n name*1=".pdf"'],
  ])('is replaced in the text of another record, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each([
    'https://x.example/?email=sales&to=rprice',
    'skype meeting with the price team',
    'acme.example/rose-garden and kesselring.example/robert',
    'a &lt; b and c &gt; d, &lt;b&gt;Robert&lt;/b&gt; &lt;i&gt;Brannock&lt;/i&gt;',
    '<p>Robert<sup>1</sup> Brannock</p>',
    'Room1 Robert, Robert12 Kesselberg',
    'filename*0="report"; filename*1="_2026.pdf"',
    'width=2; name*1=3',
  ])('leaves a page, a mark and a header of no one: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });
});

describe('a contact typed for a service, a role, a room or a place', () => {
  const run = (first: string | null, last: string) =>
    running([
      [first, last],
      ['Robert', 'Kesselring'],
    ]);

  it.each([
    ['Help', 'Desk'],
    ['Front', 'Office'],
    ['Back', 'Office'],
    ['Head', 'Office'],
    ['Call', 'Center'],
    ['Purchase', 'Order'],
    ['Web', 'Order'],
    ['Quality', 'Control'],
    ['Credit', 'Control'],
    ['Control', 'Room'],
    ['Conference', 'Room'],
    ['Meeting', 'Room'],
    ['Post', 'Room'],
    ['Project', 'Manager'],
    ['Store', 'Manager'],
    ['Duty', 'Manager'],
    ['Night', 'Shift'],
    ['Shift', 'Leader'],
    ['Supply', 'Chain'],
    ['Goods', 'In'],
    ['Security', 'Desk'],
    ['Maintenance', 'Team'],
    ['Delivery', 'Address'],
    ['Ship', 'To'],
    ['Sold', 'To'],
    ['Bill', 'To'],
    ['Site', 'Contact'],
    ['Primary', 'Contact'],
    ['Emergency', 'Contact'],
    ['Dummy', 'Contact'],
    ['Old', 'Contact'],
    ['To', 'Delete'],
    ['Do', 'Not Use'],
    ['Direct', 'Line'],
    ['Serial', 'Number'],
    ['Parts', 'Department'],
    ['Online', 'Shop'],
    ['Factory', 'Gate'],
    ['Night', 'Watch'],
    ['Bureau', 'Études'],
    ['Chef', 'Chantier'],
    ['Responsable', 'Site'],
    ['Data', 'Protection Officer'],
    ['Meeting', 'Room 2'],
    ['San', 'Marino'],
    [null, 'Help Desk'],
    [null, 'Delivery Address'],
  ])(
    'leaves %s %s in the texts of others, and reads it in theirs with its capitals',
    (one, two) => {
      const { read, found, doubts } = run(one, two);
      const name = one === null ? two : `${one} ${two}`;
      for (const text of [
        `please ask the ${name.toLowerCase()} about it`,
        `Please ask the ${name} about it`,
        `${name}: closed on Monday`,
        `the ${name.toUpperCase()} is closed`,
        `Case of Robert, for the ${name}`,
      ]) {
        expect(read(text)).toBe(text);
        expect(found(text)).toEqual([]);
        expect(doubts(text)).toEqual([]);
      }
      const [written] = one === null ? ['Ashbury'] : ['Alex Ashbury'];
      expect(read(`${name} called back`, 0)).toBe(`${written} called back`);
      expect(found(`${name} called back`, 0)).not.toEqual([]);
      const said = `we asked the ${name.toLowerCase()} about it`;
      expect(read(said, 0)).toBe(said);
      expect(found(said, 0)).toEqual([]);
    },
  );

  it.each([
    ['Customer', 'Service'],
    ['Technical', 'Support'],
    ['Accounts', 'Payable'],
    ['Human', 'Resources'],
    ['Service', 'Client'],
  ])('leaves %s %s in every text, its own among them', (one, two) => {
    const { read, found } = run(one, two);
    for (const nth of [undefined, 0, 1]) {
      const text = `${one} ${two} called, the ${one.toLowerCase()} ${two.toLowerCase()} is closed`;
      expect(read(text, nth)).toBe(text);
      expect(found(text, nth)).toEqual([]);
    }
  });

  it.each([
    'open a help desk ticket',
    'the front office and the back office',
    'a purchase order is missing',
    'Purchase order 4500012345',
    'quality control failed',
    'the data protection officer',
    'Kundenservice',
    'Delivery to San Marino',
    'Sydney, Australia',
    'the helpdesk and the callcenter',
    'https://acme.example/help-desk/purchase_order',
  ])('leaves the thing itself, whoever is typed for it: %s', (text) => {
    const { read, found } = running([
      ['Help', 'Desk'],
      ['Front', 'Office'],
      ['Purchase', 'Order'],
      ['Quality', 'Control'],
      ['Data', 'Protection Officer'],
      ['Kunden', 'Service'],
      ['San', 'Marino'],
      ['Sydney', 'Australia'],
    ]);
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });

  it('leaves neither of its words alone on their own records rewritten', () => {
    const { read } = running([
      ['Purchase', 'Order'],
      ['Help', 'Desk'],
    ]);
    const order = 'Order 4500012345 is late. Purchase Order called: the Purchase is off.';
    expect(read(order, 0)).toBe(
      'Order 4500012345 is late. Alex Ashbury called: the Purchase is off.',
    );
    expect(read('Help needed at the Desk', 1)).toBe('Help needed at the Desk');
  });

  it('lists to read again two words that may be someone', () => {
    const { read, found, doubts } = running([
      ['White', 'Fox'],
      ['Virginia', 'Beach'],
      ['Sydney', 'Australia'],
    ]);
    for (const text of [
      'Data of the White Fox',
      'Virginia Beach, VA 23451',
      'See Sydney Australia',
    ]) {
      expect(read(text)).toBe(text);
      expect(found(text)).toEqual([]);
      expect(doubts(text)).toHaveLength(1);
    }
    expect(read('Dear Virginia Beach,')).toBe('Dear Blair Birchwood,');
    expect(read('Mr White Fox called')).toBe('Mr Alex Ashbury called');
    expect(read('White Fox called', 0)).toBe('Alex Ashbury called');
  });

  it.each([
    [['Rose', 'Price'], 'Rose Price called'],
    [['Will', 'Müller'], 'ask will müller about it'],
    [['Pierre', 'Blanc'], 'vu avec pierre blanc'],
    [['Rose', 'Dupont'], 'vu avec rose dupont'],
    [['Julie', 'Compta'], 'Julie Compta a appelé'],
    [['Cruz', 'Torres'], 'Cruz Torres called'],
    [['Costa', 'Santos'], 'seen with Costa Santos'],
    [['Young', 'Park'], 'seen with Young Park'],
    [['King', 'Long'], 'seen with King Long'],
    [['Max', 'Power'], 'Max Power called'],
    [['Lee', 'Shop'], 'seen with Lee Shop'],
    [['An', 'Le'], 'seen with An Le'],
    [['Grace', 'Hall'], 'Grace Hall called'],
    [['Klein', 'Petit'], 'seen with Klein Petit'],
  ] as const)('still replaces someone whose names are words: %s', ([first, last], text) => {
    const { read, found } = run(first, last);
    expect(read(text)).toContain('Alex Ashbury');
    expect(found(text)).not.toEqual([]);
  });
});

describe('a last name that is a word, with another word a hyphen joins to it', () => {
  const { read, found, doubts } = running([
    ['Grant', 'Long'],
    ['Bill', 'Long'],
    ['Will', 'Short'],
    ['Mark', 'Short'],
    ['Will', 'Best'],
    ['Hope', 'Long'],
    ['Will', 'Double'],
    ['Marc', 'Petit'],
  ]);
  const white = running([['Pierre', 'Blanc']]);

  it.each([
    'Please grant long-term access to the vendor',
    'we bill long-distance calls apart',
    'the plug will short-circuit the board',
    'colors will best-match the original',
    'Please mark short-dated stock',
    'I hope long-term customers',
    'Will double-check',
    'un petit marc-de-café',
    'will long-poll',
    'will price-match',
  ])('stays, letter for letter, in the text of another: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
    expect(doubts(text)).toEqual([]);
  });

  it('stays in French as well, "une pierre blanc-cassé"', () => {
    const text = 'une pierre blanc-cassé';
    expect(white.read(text)).toBe(text);
    expect([...white.found(text), ...white.doubts(text)]).toEqual([]);
  });

  it.each(['Grant Long-Term Access', 'GRANT LONG-TERM ACCESS', 'grant long-smith called'])(
    'stays where it may be someone, listed to read again: %s',
    (text) => {
      expect(read(text)).toBe(text);
      expect(found(text)).toEqual([]);
      expect(doubts(text)).toHaveLength(1);
    },
  );

  it.each([
    ['Grant Long-Smith called', 'Alex Ashbury called'],
    ['Will Short-Hahn', 'Casey Cranmore'],
  ])('goes with the name joined to it: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
  });

  it('goes in the texts about its person', () => {
    expect(read('Grant Long-Term Care', 0)).not.toContain('Long');
    expect(found('Grant Long-Term Care', 0)).not.toEqual([]);
  });
});

describe('a name that is a word as well, in the texts about whoever has it', () => {
  const run = running([
    ['Robert', 'White'],
    ['Astrid', 'Monday'],
    ['Tor', 'Case'],
    ['Jin', 'You'],
    ['Marcus', 'Price'],
    ['Lucía', 'Blanco'],
    ['Heike', 'Freitag'],
    ['Odile', 'Page'],
  ]);
  /** What the texts of a record that holds a first and a last name become. */
  const itsOwn = (nth: number, first: string, last: string) => {
    const [firstWritten, lastWritten] = WRITTEN[nth]!;
    const known = [
      { field: 'FirstName', original: first, masked: firstWritten },
      { field: 'LastName', original: last, masked: lastWritten },
    ];
    const names = withOwnNames(known, undefined)!;
    return (text: string): string => {
      const written = redactText(text, { known, names, digest, machines: true });
      expect(redactShortText(text, { known, names, digest })).toBe(written);
      expect(knownValuesLeftIn(written, known, true)).toEqual([]);
      return written;
    };
  };
  const OWN = [
    itsOwn(0, 'Robert', 'White'),
    itsOwn(1, 'Astrid', 'Monday'),
    itsOwn(2, 'Tor', 'Case'),
    itsOwn(3, 'Jin', 'You'),
    itsOwn(4, 'Marcus', 'Price'),
    itsOwn(5, 'Lucía', 'Blanco'),
    itsOwn(6, 'Heike', 'Freitag'),
    itsOwn(7, 'Odile', 'Page'),
  ];

  it.each([
    [0, 'Colour: White'],
    [0, '{"color": "White"}'],
    [0, 'White: 45 EUR'],
    [1, 'Sent: Monday, May 4, 2026 9:00 AM'],
    [1, 'Open Monday to Friday'],
    [1, 'On Monday, we call'],
    [2, 'SELECT Id FROM Case'],
    [2, 'the Case__c object'],
    [2, 'Support Case 0012'],
    [3, 'Thank You for your order'],
    [3, 'If You are late'],
    [4, 'List Price: 45 EUR'],
    [4, 'Price | 45 EUR'],
    [5, 'Color: Blanco'],
    [6, 'Gesendet: Freitag, 4. Mai 2026 09:00'],
  ] as const)('stays where it says the word, and is not listed (%i): %s', (nth, text) => {
    expect(run.read(text, nth)).toBe(text);
    expect(OWN[nth]!(text)).toBe(text);
    expect(run.found(text, nth)).toEqual([]);
    expect(run.doubts(text, nth)).toEqual([]);
  });

  it.each([
    [0, 'a White shirt'],
    [0, 'printed in White'],
    [0, 'Black and White print'],
    [4, 'our Price is too high'],
    [5, 'papel Blanco'],
    // As someone writes down a call: a name, then what they said.
    [0, 'White: yes'],
    [0, 'White : oui, il confirme'],
    [0, 'White: no, she refuses'],
    [4, 'Price: yes, he agrees'],
    [0, 'Status: White refused'],
  ] as const)('stays where it reads as the word, listed to read again (%i): %s', (nth, text) => {
    expect(run.read(text, nth)).toBe(text);
    expect(OWN[nth]!(text)).toBe(text);
    expect(run.found(text, nth)).toEqual([]);
    expect(run.doubts(text, nth)).toHaveLength(1);
  });

  it.each([
    [2, 'Case has been ill', 'Cranmore has been ill'],
    [2, 'Case no longer answers', 'Cranmore no longer answers'],
    [7, 'Page is down with flu', 'Holloway is down with flu'],
    [7, 'Page does not answer', 'Holloway does not answer'],
  ] as const)(
    'stays on a case where it starts a sentence of either, listed to read again, and goes from their own record (%i): %s',
    (nth, text, expected) => {
      expect(run.read(text, nth)).toBe(text);
      expect(run.doubts(text, nth)).toHaveLength(1);
      expect(OWN[nth]!(text)).toBe(expected);
    },
  );

  it.each([
    [0, 'Regards,\nWhite', 'Regards,\nAshbury'],
    [0, 'Colour: White, says Robert White', 'Colour: White, says Alex Ashbury'],
    [0, 'Owner: White', 'Owner: Ashbury'],
    [0, 'Mr White wants it in white', 'Mr Ashbury wants it in white'],
    [0, 'the White account', 'the Ashbury account'],
    [0, 'Dear White,', 'Dear Ashbury,'],
    [1, 'Monday called back', 'Birchwood called back'],
    [1, 'Mrs Monday, on Monday', 'Mrs Birchwood, on Monday'],
    [2, 'ask Case about it', 'ask Cranmore about it'],
    [2, 'Case called: SELECT Id FROM Case', 'Cranmore called: SELECT Id FROM Case'],
    [3, 'Dear Mr You,', 'Dear Mr Dunmere,'],
    [3, 'Dear You, thank You', 'Dear Dunmere, thank You'],
    [4, 'ask Price about it', 'ask Eastlake about it'],
    [5, 'Llamar a Blanco mañana', 'Llamar a Fairburn mañana'],
    [0, 'Status: White called', 'Status: Ashbury called'],
    [2, 'please phone Case', 'please phone Cranmore'],
    [7, 'call back Page', 'call back Holloway'],
    [6, 'Freitag hat angerufen', 'Garrick hat angerufen'],
    [6, 'Herr Freitag kommt am Freitag', 'Herr Garrick kommt am Freitag'],
  ] as const)('goes where it stands as the name (%i): %s', (nth, text, expected) => {
    expect(run.read(text, nth)).toBe(expected);
    expect(OWN[nth]!(text)).toBe(expected);
    expect(run.found(text, nth)).not.toEqual([]);
    expect(run.found(expected, nth)).toEqual([]);
  });
});

describe('a company called by a word, in the texts tied to it', () => {
  const tied = (name: string) => {
    const names = new RunNames();
    names.addCompany('001000000000001AAA', name, () => 'Nova Industries');
    const around = names.around({ Id: '500000000000001AAA', AccountId: '001000000000001AAA' });
    const known = [{ field: 'Name', original: name, masked: 'Nova Industries' }];
    const [company] = around.companies;
    return (text: string): string => {
      const written = redactText(text, { names: around, digest, machines: true });
      expect(redactShortText(text, { names: around, digest })).toBe(written);
      // And in those of the account itself.
      const own = { known, names: withOwnNames(known, undefined), digest };
      expect(redactText(text, { ...own, machines: true })).toBe(written);
      expect(redactShortText(text, { ...own, names: around })).toBe(written);
      expect(knownValuesLeftIn(text, known, true).length > 0).toBe(written !== text);
      expect(namesCompany(text, company!, true)).toBe(written !== text);
      expect(namesCompany(written, company!, true)).toBe(false);
      return written;
    };
  };

  it.each([
    ['Total', ['Total: 12 500 EUR', 'Total 12 500 EUR', 'Grand Total', 'Total due on Monday']],
    ['Total', ['the Total is wrong', 'Facture Total 4417,50', 'Facture Total 4417 EUR']],
    ['Next', ['Next step: call', 'Next Step', 'Next week', 'the Next meeting']],
    ['Box', ['PO Box 123', 'P.O. Box 123', 'Drop Box']],
    ['Free', ['Free shipping', 'Free of charge', 'Feel Free to call', 'free shipping']],
    ['Orange', ['Colour: Orange', 'an orange box']],
  ])('leaves the word %s where it says itself', (name, texts) => {
    const read = tied(name);
    for (const text of texts) expect(read(text)).toBe(text);
  });

  it.each([
    ['Total', 'chez Total', 'chez Nova Industries'],
    ['Total', 'Total called, Total: 45 EUR', 'Nova Industries called, Total: 45 EUR'],
    ['Total', 'Total - renewal', 'Nova Industries - renewal'],
    ['Total', 'Client: Total', 'Client: Nova Industries'],
    ['Next', 'order of Next', 'order of Nova Industries'],
    ['Box', 'meeting at Box', 'meeting at Nova Industries'],
    ['Free', 'client Free', 'client Nova Industries'],
    // It has an article before it as a word does, and numbers of its own.
    ['Apple', 'An Apple employee called', 'An Nova Industries employee called'],
    ['Apple', 'the Apple headquarters', 'the Nova Industries headquarters'],
    ['Apple', 'Our Apple contact left', 'Our Nova Industries contact left'],
    ['Orange', 'The Orange technician came', 'The Nova Industries technician came'],
    ['Orange', 'notre Orange Livebox', 'notre Nova Industries Livebox'],
    ['Total', 'the Total refinery called us', 'the Nova Industries refinery called us'],
    ['Shell', 'the Shell buyer', 'the Nova Industries buyer'],
    ['Boots', 'the Boots pharmacy in Leeds', 'the Nova Industries pharmacy in Leeds'],
    ['Next', 'the Next headquarters', 'the Nova Industries headquarters'],
    ['Target', 'their Target store', 'their Nova Industries store'],
    ['Total', 'Facture Total 4417', 'Facture Nova Industries 4417'],
    ['Total', 'Contrat Total 45 sites', 'Contrat Nova Industries 45 sites'],
  ])('replaces the company %s: %s', (name, text, expected) =>
    expect(tied(name)(text)).toBe(expected),
  );
});
