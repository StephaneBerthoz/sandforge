import { describe, expect, it } from 'vitest';
import { PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { asItReads, readingsOf, wordsJoined } from './textAsRead.js';
import { redactText } from './textRedaction.js';

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

describe('asItReads', () => {
  it.each([
    ['a link that escapes it', 'https://x.example/?email=zq%40acme.example'],
    ['an entity', '<p>zq&#64;acme.example</p>'],
    ['an encoded word', `From: =?UTF-8?B?${base64('zq@acme.example')}?=`],
    [
      'the body of a message',
      `Content-Type: text/plain\nContent-Transfer-Encoding: base64\n\n${base64('Écrire à zq@acme.example demain')}\n`,
    ],
    ['a word cut in two', 'zq@ac\u00adme.example'],
    ['a sign spelled', 'zq (at) acme [dot] example'],
  ])('says the address a text writes by %s', (_by, text) => {
    expect(text).not.toContain('zq@acme.example');
    expect(asItReads(text)).toContain('zq@acme.example');
  });

  it.each([
    'Rappeler demain, 3 @ 5 EUR',
    'Jean-Pierre\n- oui\n- non',
    'https://shop.example/parcel/42?of=8',
    '',
  ])('is the text itself where it writes nothing otherwise: %j', (text) => {
    expect(asItReads(text)).toBe(text);
  });

  it('makes one number of no two readings', () => {
    expect(asItReads('12&nbsp;345')).toBe('12&nbsp;345 | 12 345');
  });
});

describe('readingsOf', () => {
  it('reads a rich text by its lines, as redact does', () => {
    const lines = readingsOf('Mme <b>Quor&shy;vath</b><br>Z&eacute;lie').map((reading) =>
      reading.split('\n').filter((line) => !/^\|*$/.test(line)),
    );
    expect(lines).toEqual([
      ['Mme Quor\u00advath', 'Zélie'],
      ['Mme Quorvath', 'Zélie'],
    ]);
  });

  it('gives an address the word "at" alone writes where it is one held', () => {
    const text = 'zq at acme.example';
    expect(readingsOf(text)).toEqual([text]);
    expect(readingsOf(text, new Set(['zq@acme.example']))).toEqual([text, 'zq@acme.example']);
  });

  it('leaves a file a message carries', () => {
    const picture = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]),
      Buffer.from('zq@acme.example'),
    ]);
    const text = `Content-Type: image/png\nContent-Transfer-Encoding: base64\n\n${picture.toString('base64')}\n`;
    expect(readingsOf(text).join()).not.toContain('zq@acme.example');
  });
});

describe('wordsJoined', () => {
  it('gives the words of each link and of what an underscore joins', () => {
    expect(
      wordsJoined('Voir https://x.example/in/zelie-quorvath et cv_zelie_quorvath, demain'),
    ).toEqual(['https: x example in zelie quorvath', 'cv zelie quorvath']);
    expect(wordsJoined('https://x.example/?to=zelie.quorvath@acme.example&n=2')).toEqual([
      `https: x example ${'|'.repeat(27)} 2 | to | n`,
    ]);
  });
});

describe('what a run that anonymizes everything wrote', () => {
  const PEOPLE = [
    ['003000000000001AAA', 'Zélmirande', 'Quorvath'],
    ['003000000000002AAA', 'Astrid', 'Lindqvist'],
    ['003000000000003AAA', 'Anne-Lise', 'van Brandvold'],
  ] as const;
  const names = new RunNames();
  const verified = new PeopleOfTheRun(true);
  for (const [id, first, last] of PEOPLE) {
    names.addPerson({ id, first, last }, () => ({ first: 'Rory', last: 'Hale' }));
    verified.addPerson(id, first, last);
  }
  const address = 'zq@acme.example';
  const known = [{ original: address, masked: 'grace@example.invalid', field: 'Email' }];
  const inQ = (text: string): string =>
    Array.from(Buffer.from(text, 'utf8'), (byte) => `=${byte.toString(16).toUpperCase()}`).join('');
  const half = (text: string): number => Math.ceil(text.length / 2) + 1;

  /** The forms a text writes someone in, each with what it says before and after it. */
  const FORMS: ReadonlyArray<(said: string) => string> = [
    (said) => said,
    (said) => `'${said}'`,
    (said) => `'Dossier 45' ${said} a dit`,
    (said) => `=?UTF-8?B?${base64(said)}?= <x>`,
    (said) => `=?UTF-8?Q?${inQ(said)}?=`,
    (said) => `voir https://x.example/?n=${encodeURIComponent(said)}&b=1`,
    (said) => `voir https://x.example/|${said}. merci`,
    (said) => `<b>${said}</b>`,
    (said) => `${said}<br>`,
    (said) => `${said.replace(' ', ' <span class=SpellE>')}</span>`,
    (said) => `<i>${said.replace(' ', '</i> ')} a dit`,
    (said) => `${said.slice(0, half(said))}<b>${said.slice(half(said))}</b> a dit`,
    (said) =>
      `<a href="https://x.example/p">https://x.example/p</a>${said.replace(' ', ' <i>')}</i>`,
    (said) => `${said.slice(0, half(said))}\u00ad${said.slice(half(said))}`,
    (said) => said.replace(' ', '&nbsp;'),
  ];
  const SAID = [
    ...PEOPLE.flatMap(([, first, last]) => [
      `${first} ${last}`,
      `${last}, ${first}`,
      `Mme ${last}`,
    ]),
    address,
    'zq (at) acme.example',
    'zq [at] acme [dot] example',
  ];

  it.each([
    ['a long text', redactText],
    ['a text of one line', redactShortText],
  ])('reads as holding none of them, in %s', (_kind, redact) => {
    const left = SAID.flatMap((said) =>
      FORMS.flatMap((form) =>
        [{ Id: '500000000000001AAA' }, { Id: '500000000000001AAA', ContactId: PEOPLE[0][0] }]
          .map((record) => {
            const text = redact(form(said), {
              known,
              names: names.around(record),
              digest: () => 'a'.repeat(64),
              machines: true,
              encoded: true,
            });
            const isLeft =
              verified.foundIn(text, record).size > 0 ||
              readingsOf(text, new Set([address])).some((read) => read.includes(address));
            return isLeft ? `${form(said)} -> ${text}` : '';
          })
          .filter((each) => each !== ''),
      ),
    );
    expect(left).toEqual([]);
  });
});
