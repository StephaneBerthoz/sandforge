import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { addressCutAtTheEnd, emailsIn, ownPartOf, type AddressesAround } from './emailsInText.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue } from './textRedaction.js';
import { cpuTimer } from '../../test/cpuTime.js';

const read = (text: string, around?: AddressesAround): string[] =>
  emailsIn(text, around).flatMap(({ addresses }) => addresses);

const digest = (input: string): string => createHash('sha256').update(input).digest('hex');
const everything = { digest, machines: true };

describe('emailsIn', () => {
  it.each([
    ["to jean.o'rourke@web.example.", "jean.o'rourke@web.example"],
    ['zq_web.example#EXT#@tenant.example', 'zq_web.example#EXT#@tenant.example'],
    ['bounce+zq=web.example@bounce.example', 'bounce+zq=web.example@bounce.example'],
    ['zq@\n> web.example', 'zq@web.example'],
    ['zq@web\n.example', 'zq@web.example'],
    ['z.quorvath@web.\ncom is', 'z.quorvath@web.com'],
    ['zq@[IPv6:2001:db8::1]', 'zq@[IPv6:2001:db8::1]'],
    ['zq@web.example06 12 34', 'zq@web.example'],
    ['zq@web.example-old', 'zq@web.example'],
    ['zq@163.com', 'zq@163.com'],
    ['zq@xn--p1ai.xn--p1ai', 'zq@xn--p1ai.xn--p1ai'],
    ['prvs=1234=zq@web.example', 'zq@web.example'],
    ['email=jane.do@web.example&x=1', 'jane.do@web.example'],
    ['zq=web.example@mailer.example', 'zq=web.example@mailer.example'],
    ['to r&d.quorvath@web.example', 'r&d.quorvath@web.example'],
    ['quorvath/zelmirande@web.example', 'quorvath/zelmirande@web.example'],
    ['quorvath!zelmirande@web.example', 'quorvath!zelmirande@web.example'],
    ['zelmirande~quorvath@web.example', 'zelmirande~quorvath@web.example'],
    // A sign no letter stands before joins nothing to it.
    ['06 12 34 56 78/zq@web.example', 'zq@web.example'],
    ['~zq@web.example', 'zq@web.example'],
    ['?a=b&c=zq@web.example', 'zq@web.example'],
    ['https://web.example/quorvath/zq@web.example', 'zq@web.example'],
    ["https://web.example/a/n'diaye@web.example", "n'diaye@web.example"],
  ])('reads %j', (text, address) => {
    expect(read(text)).toEqual([address]);
  });

  it('takes an elision off, but for an address the record holds with one', () => {
    expect(read("l'adresse d'angelo@web.example")).toEqual(['angelo@web.example']);
    const held = new Map([["d'angelo@web.example", '']]);
    expect(read("l'adresse d'angelo@web.example", { held })).toEqual(["d'angelo@web.example"]);
    expect(read("jusqu'anne@web.example")).toEqual(['anne@web.example']);
  });

  it('reads the start of a last name with its apostrophe where no word before it takes one', () => {
    for (const before of ['', 'Write to ', 'From: ', 'Contact ', 'zq@web.example, ']) {
      expect(read(`${before}d'angelo@web.example`).at(-1), before).toBe("d'angelo@web.example");
    }
    expect(read("n'diaye@web.example")).toEqual(["n'diaye@web.example"]);
    const held = new Map([['angelo@web.example', '']]);
    expect(read("d'angelo@web.example", { held })).toEqual(['angelo@web.example']);
  });

  it('says where each may start, past the words a sign joins to it', () => {
    const [found] = emailsIn('to quorvath/zel~mirande@web.example');
    expect(found).toMatchObject({ start: 3, starts: [3, 12, 16] });
    expect(ownPartOf(found)).toEqual([16, 35]);
    const held = new Map([['mirande@web.example', '']]);
    expect(read('quorvath/mirande@web.example', { held })).toEqual(['mirande@web.example']);
  });

  it('leaves the picture an email shows, but for one named by the address of someone', () => {
    const picture = 'cid:zq@web.example';
    expect(read(picture)).toEqual([]);
    expect(read(picture, { held: new Map([['zq@web.example', '']]) })).toEqual(['zq@web.example']);
    expect(read(picture, { isSomeone: (local) => local === 'zq' })).toEqual(['zq@web.example']);
  });

  it('reads the start of a next line for the end of an address where a mailbox stands before it', () => {
    expect(read('Thanks\n@web.example')).toEqual([]);
    expect(read('to zq\n@web.example', { isSomeone: (local) => local === 'zq' })).toEqual([
      'zq@web.example',
    ]);
  });

  it('takes a time in proportion to the text', () => {
    for (const text of ['a@', '@', 'a@\n', 'a@b.c1.', "a'", '{a,b', 'https://a.example/a@b ']) {
      const long = `${text.repeat(131_072 / text.length)}@web.example`;
      const spent = cpuTimer();
      emailsIn(long);
      emailsIn(`a@${'b.'.repeat(65_000)}`);
      expect(spent(), text).toBeLessThan(2_000);
    }
  });
});

describe('addressCutAtTheEnd', () => {
  it('finds what is left of an address, and whose it is where one of the record starts so', () => {
    const held = ['zelmirande.quorvath@web.example', 'support@web.example'];
    expect(addressCutAtTheEnd('to rkessler@halvorsen-l')).toEqual({
      start: 3,
      address: 'rkessler@halvorsen-l',
    });
    expect(addressCutAtTheEnd('to Zelmirande.Quorvath@w', held)?.address).toBe(held[0]);
    expect(addressCutAtTheEnd('to zelmirande.quo', held)?.address).toBe(held[0]);
    expect(addressCutAtTheEnd('to r&d.quorvath@halvorsen-l')?.address).toBe(
      'r&d.quorvath@halvorsen-l',
    );
    for (const text of ['ask the support', 'zelm', 'paid 3@5', 'logo@2x', 'web.example']) {
      expect(addressCutAtTheEnd(text, held), text).toBeUndefined();
    }
  });
});

describe('the addresses a run that anonymizes everything replaces', () => {
  const known: readonly KnownValue[] = [
    { original: "jean.o'rourke@web.example", masked: 'grace@example.invalid', field: 'Email' },
  ];

  it('are the one of the record, its apostrophe curly or not', () => {
    for (const text of ["to jean.o'rourke@web.example", 'to Jean.O\u2019Rourke@web.example']) {
      expect(redactText(text, { ...everything, known })).toBe('to grace@example.invalid');
      expect(redactShortText(text, { digest, known })).toBe('to grace@example.invalid');
    }
  });

  it('go whatever name or phone a sign joins to them', () => {
    const name = { original: 'Zelmirande Quorvath', masked: 'Grace Hopper', field: 'Name' };
    const holder = { ...everything, encoded: true, known: [name] };
    for (const text of [
      'Zelmirande Quorvath/zq@web.example',
      'Zelmirande Quorvath & sons',
      'quorvath/zq@web.example',
      '06 12 34 56 78/zq@web.example',
    ]) {
      const written = redactText(text, holder);
      expect(written, text).not.toMatch(/quorvath|zelmirande|zq@|34 56/i);
      const short = redactShortText(text, { ...holder, digest });
      expect(short, text).not.toMatch(/quorvath|zelmirande|zq@|34 56/i);
    }
  });

  it('go from a link its apostrophe ends', () => {
    for (const link of [
      "https://web.example/a/n'diaye@web.example",
      "https://d'angelo@web.example/x",
    ]) {
      for (const redact of [redactText, redactShortText]) {
        expect(redact(link, { ...everything, encoded: true }), link).not.toMatch(/diaye|angelo/);
      }
    }
  });

  it('are one each for those of one host', () => {
    const written = redactText('{jo,zq}@web.example', everything);
    expect(written).toBe(
      ['jo', 'zq'].map((local) => redactText(`${local}@web.example`, everything)).join(', '),
    );
  });

  it('are the one the end of its field cut, where the text is as long as it', () => {
    const text = 'Call jean.o\u2019rourke@web.ex';
    for (const redact of [redactText, redactShortText]) {
      expect(redact(text, { ...everything, known, length: text.length })).toBe('Call');
      expect(redact(text, { ...everything, known, readWithin: text.length })).toBe(
        'Call grace@example.invalid',
      );
      expect(redact('Call zq@web', { ...everything, length: 200 })).toBe('Call zq@web');
    }
  });

  it('are those of 1.95 alone in the mode standard', () => {
    const text = "jean.o'rourke@web.example zq@web .example logo@2x.png";
    expect(redactText(text, { digest })).toMatch(
      /^jean\.o'redacted-\w{8}@example\.invalid zq@web \.example redacted-\w{8}@example\.invalid$/,
    );
  });
});
