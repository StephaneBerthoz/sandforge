import { describe, expect, it } from 'vitest';
import { disguisedAddressesIn } from './disguisedAddresses.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue } from './textRedaction.js';

const KNOWN: readonly KnownValue[] = [
  { original: 'Quorvath', masked: 'Ashfield', field: 'LastName' },
  { original: 'zq@acme.example', masked: 'grace@example.invalid', field: 'Email' },
];
const digest = (): string => 'a'.repeat(64);

/** A text as a run that anonymizes everything writes it, as a long one and as a field of one line. */
const redacted = (text: string): string => {
  const long = redactText(text, { known: KNOWN, digest, machines: true });
  expect(redactShortText(text, { known: KNOWN, digest })).toBe(long);
  return long;
};

const addresses = (text: string, held: readonly string[] = []): string[] =>
  disguisedAddressesIn(text, new Set(held)).map(({ address }) => address);

describe('an address written so that no machine reads it', () => {
  it.each([
    'zq (at) acme.example',
    'zq(at)acme.example',
    'ZQ (AT) ACME.EXAMPLE',
    'zq [at] acme [dot] example',
    'zq {at} acme {dot} example',
    'zq (ät) acme (punkt) example',
    'zq (arobase) acme (point) example',
    'zq [arroba] acme [punto] example',
    'zq (@) acme.example',
    'zq @ acme.example',
    'zq @acme.example',
    'zq@ acme.example',
    'zq at acme dot example',
    'zq at acme.example',
  ])('is the one its record holds: %s', (text) => {
    expect(redacted(`Écrire à ${text}, merci`)).toBe('Écrire à grace@example.invalid, merci');
  });

  it.each([
    ['bob (at) shop.example', 'bob@shop.example'],
    ['bob.roy [at] mail.shop [dot] co [dot] uk', 'bob.roy@mail.shop.co.uk'],
    ['bob @ shop.com', 'bob@shop.com'],
    ['Écrire à bob.roy @ shop.com', 'bob.roy@shop.com'],
    ['roy42 @ shop.com', 'roy42@shop.com'],
    ['webinar (at) shop.com', 'webinar@shop.com'],
    ['bob at shop dot com', 'bob@shop.com'],
  ])('is someone’s the run does not know as well: %s', (text, address) => {
    expect(addresses(text)).toEqual([address]);
    expect(redacted(text)).toBe(text.replace(/\S+ ?[([@a].*/, 'redacted-aaaaaaaa@example.invalid'));
  });

  it('is someone’s of the run where their name or their login stands before a bare sign', () => {
    const names = new RunNames();
    names.addPerson(
      { id: '003000000000001AAA', first: 'Zelmirande', last: 'Quillfeather' },
      () => ({
        first: 'Nora',
        last: 'Keller',
      }),
    );
    const options = { known: KNOWN, names: names.around({}), digest, machines: true };
    for (const redact of [redactText, redactShortText]) {
      for (const local of [
        'quillfeather',
        'zelmirande',
        'zquillfeather',
        'zelmirandequillfeather',
      ]) {
        expect(redact(`Vu ${local} @ client.com hier`, options)).toBe(
          'Vu redacted-aaaaaaaa@example.invalid hier',
        );
      }
      expect(redact('Quillfare @ client.com, webinar @ client.com', options)).toBe(
        'Quillfare @ client.com, webinar @ client.com',
      );
    }
  });

  it.each([
    'arrive (at) noon',
    'arrive (at) 12.30',
    '3 @ 5 EUR',
    '3 @ 5.50 EUR',
    '12 pcs @ 3.20',
    'meet at acme.com',
    'lunch @ acme.com',
    'webinar @ zoom.us',
    'standup @ zoom.us at 9',
    'kickoff @ client.com',
    'pizza @ luigi.it',
    'follow-up @ client.com',
    'summer @ client.com',
    'demain 5pm @ zoom.us',
    'v2.1 @ client.com',
    'RDV @ acme.com',
    'Dupont @ acme.com travaille',
    'réunion @ acme.com',
    'bob at shop.com',
    'suivre @acme.officiel',
    'on @ paris.then',
    'boom at the dot com',
    'look (at) the.Example',
    '@ home',
    'a (at) b',
  ])('is no place, no price and no one to follow: %s', (text) => {
    expect(addresses(text)).toEqual([]);
    expect(redacted(text)).toBe(text);
  });

  it('says where it stands', () => {
    expect(disguisedAddressesIn('à zq (at) acme.example.')).toEqual([
      { start: 2, end: 22, address: 'zq@acme.example' },
    ]);
  });

  it('is left by rules someone wrote, which write what they wrote', () => {
    const text = 'Écrire à zq (at) acme.example';
    expect(redactText(text, { known: KNOWN, digest })).toBe(text);
  });
});
