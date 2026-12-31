/**
 * What it costs a run that anonymizes everything to read a text in every form
 * it may write a name in: next to nothing where it writes none, and no more a
 * character however often a text repeats what one begins with.
 */
import { describe, expect, it, vi } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);

const KNOWN: readonly KnownValue[] = [
  { original: 'Zélmirande', masked: 'Grace', field: 'FirstName' },
  { original: 'Quorvath', masked: 'Ashfield', field: 'LastName' },
  { original: 'zq@acme.example', masked: 'grace@example.invalid', field: 'Email' },
  { original: '+33612345678', masked: '+33639981234', field: 'Phone' },
];

/** The names of a run of two thousand people, in a text that points at none. */
function around(): ReturnType<RunNames['around']> {
  const names = new RunNames();
  for (let at = 0; at < 2_000; at++) {
    const letters = [676, 26, 1].map((place) =>
      String.fromCharCode(97 + (Math.floor(at / place) % 26)),
    );
    const word = letters.join('');
    names.addPerson(
      { id: `003${String(at).padStart(12, '0')}`, first: `Q${word}ande`, last: `Z${word}vath` },
      () => ({ first: 'Rory', last: 'Hale' }),
    );
  }
  return names.around({ Id: '500000000000001' });
}

/** Five thousand characters of what a note says, with no name in it. */
function note(at: number): string {
  const said = [
    `The parcel ${at} was delivered to the office yesterday and the customer called back about the invoice.`,
    'Please confirm whether the shipment can leave the warehouse before Friday, total 12,50 EUR.',
    'Bonjour, nous avons bien reçu votre demande et le dossier est en cours de traitement.',
    'Merci de rappeler demain matin, le livreur attend une nouvelle adresse du responsable.',
  ];
  let text = '';
  for (let next = at; text.length < 5_000; next++) text += `${said[next % said.length]} `;
  return text;
}

describe('redactText, the forms a name is written in', () => {
  it('costs next to nothing where the text writes none', () => {
    const names = around();
    const texts = Array.from({ length: 150 }, (_, at) => note(at));
    const costOf = (encoded: boolean): number => {
      const worked = cpuTimer();
      for (const text of texts)
        redactText(text, { known: KNOWN, names, digest, machines: true, encoded });
      return worked();
    };
    let [every, letters] = [Infinity, Infinity];
    // A twentieth more, measured on ten thousand of them; the rest is what a
    // busy machine adds, less of it the more rounds are played.
    const isClose = (): boolean => every < 1.4 * letters + 5;
    for (let round = 0; round < 6 || (round < 60 && !isClose()); round++) {
      letters = Math.min(letters, costOf(false));
      every = Math.min(every, costOf(true));
    }
    expect(every).toBeLessThan(1.4 * letters + 5);
  });

  it('costs no more a character however often it repeats what one begins with', () => {
    const names = around();
    for (const unit of [
      'zq@ ',
      ' @ acme.',
      'zq (at) ',
      '(at)',
      'zq at acme dot ',
      ' dot ',
      'login ',
      'user: zquor',
      'ACME\\zq',
      '=?',
      '=?utf-8?q?zq',
      '=?utf-8?B?eg==?= ',
      '=?utf-8?Q?=E9?= ',
      '=?gb2312?B?/w==?= ',
      '=?gb2312?Q?A=81?= ',
      '=?utf-8?Q?R=E9union_d=E9placee_pour_la_soci=E9t=E9_du_nord?=\r\n ',
      '=C3=A9',
      '=\n',
      'x=\n',
      '%41',
      '%25',
      '&#x40;',
      '&amp;',
      'zelmirande_',
      'zelmirande-',
      'a-1_',
      'quor-\n',
      '\u00ad',
      'q\u200b',
      'M\u200bme Quorvath ',
      '<wbr>',
      '<b>q',
      '<b>zelmirande</b> ',
      '<b>Qaaaande</b> <i>Zaabvath</i>',
      'https://wa.me/3361 ',
      'https://x.example/',
      'https://x.example/?a=zelmirande&b=',
      '/zelmirande',
      '&amp;zelmirande=',
      '?&/#',
      '?tel=06 12 ',
      'QuorvathZelmirande',
      'zelmirande.quorvath ',
      'Content-Transfer-Encoding: base64\n\n',
      'Content-Transfer-Encoding: base64\n\nQuorvath\n',
      'Content-Transfer-Encoding: base64\n\neg==\n',
      'eg==\n',
      '--b\n',
    ]) {
      const text = `${unit.repeat(Math.ceil(100_000 / unit.length))}!`;
      for (const redact of [redactText, redactShortText]) {
        const worked = cpuTimer();
        redact(text, { known: KNOWN, names, digest, machines: true });
        expect(worked(), `${redact.name}: ${JSON.stringify(unit)}`).toBeLessThan(4_000);
      }
    }
  });

  it('costs no more a name of the record however many of them a text holds', () => {
    const names = around();
    for (const unit of ['zelmirande_', 'zelmirande.quorvath ', 'Dean Zelmirande, ']) {
      const text = `${unit.repeat(Math.ceil(400_000 / unit.length))}!`;
      const worked = cpuTimer();
      redactShortText(text, { known: KNOWN, names, digest, machines: true });
      expect(worked(), JSON.stringify(unit)).toBeLessThan(4_000);
    }
  });
});

describe('redactText, a rich text that says the same again and again', () => {
  const paragraph =
    '<p class="MsoNormal"><span style="font-size:11.0pt">The parcel left the warehouse.</span></p>';
  /** An email that names someone, then their first name alone, `times` paragraphs apart. */
  const email = (times: number): string =>
    `<p>From: Qaaaande Zaaavath</p>${paragraph.repeat(times)}<p>Kind regards, Qaaaande</p>`;

  it('is read once for each thing it says, and gives it wherever it is said', () => {
    const names = around();
    const read = vi.fn(names.foundIn);
    const readingsOf = (times: number): number => {
      read.mockClear();
      const redacted = redactText(email(times), {
        names: { ...names, foundIn: read },
        digest,
        machines: true,
      });
      expect(redacted).toBe(
        `<p>From: Rory Hale</p>${paragraph.repeat(times)}<p>Kind regards, Rory</p>`,
      );
      return read.mock.calls.length;
    };

    expect(readingsOf(400)).toBeLessThanOrEqual(readingsOf(4));
  });

  it('is written over at each place it says a name', () => {
    const line = '<p class="MsoNormal">Qaaaande Zaaavath, zq@acme.example, 01 98 76 54 32</p>';
    const redacted = redactText(line.repeat(50), { names: around(), digest, machines: true });

    const [first] = redacted.split('</p>');
    expect(first).toMatch(/^<p class="MsoNormal">Rory Hale, /);
    expect(first).not.toMatch(/acme|98 76/);
    expect(redacted).toBe(`${first}</p>`.repeat(50));
  });
});
