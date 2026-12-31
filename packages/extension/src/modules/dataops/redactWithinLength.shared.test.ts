import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { AnonymizationEngine } from './AnonymizationEngine.js';
import { ErasedPeople } from './erasedPeople.js';
import { TextsCutShort } from './textsCut.js';
import { ForgeAnonymizer } from '../forge/ForgeAnonymizer.js';
import { DeterministicPseudonymizer } from '../frozendataset/DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from '../frozendataset/FrozenDatasetAnonymizer.js';
import { parsePseudonymRules } from '../frozendataset/rulesFile.js';
import { anonymizeSyncRow } from '../sync/syncAnonymization.js';

/**
 * One rule for a redacted text that outgrew its field, played by the modules
 * that redact: Forge, DataOps, its erasure, Sync and Frozen.
 *
 * A short address becomes `redacted-…@example.invalid`, an account number
 * `[ACCOUNT NUMBER]`: a text the org held at its limit came out longer, and
 * the org refused the record as too long. Forge and DataOps wrote it whole,
 * Sync cut it at a character, an address or a token in two, and Frozen cut it
 * at a word, which a token with a space in it is not.
 */

/** The field: a text area of 255, as the live gate deploys one. */
const FIELD = 'W68_Note__c';
const LENGTH = 255;

/** A text of exactly 255 characters, full of short addresses, account and card numbers. */
function heldText(offset: number): string {
  const parts: string[] = ['w'.repeat(offset + 1)];
  for (let i = 0; parts.join(' ').length < LENGTH * 2; i++) {
    parts.push(`m${i}@b.fr`, 'acct', String(1_234_567 + i), 'card 4111 1111 1111 1111');
  }
  return parts.join(' ').slice(0, LENGTH);
}

/** The same with no space at all: short addresses run together by a semicolon. */
function addressList(offset: number): string {
  const parts: string[] = ['w'.repeat(offset + 1)];
  for (let i = 0; parts.join(';').length < LENGTH * 2; i++) parts.push(`u${i}@ab.fr`);
  return parts.join(';').slice(0, LENGTH);
}

/** A text of 255 written in Japanese, with no space: an address and an emoji in each sentence. */
function japanese(offset: number): string {
  const parts: string[] = ['あ'.repeat(offset + 1)];
  for (let i = 0; parts.join('').length < LENGTH * 2; i++)
    parts.push(`ご連絡は：k${i}@ab.fr。よろしく😀`);
  const text = parts.join('').slice(0, LENGTH);
  // As the org holds it: no half of an emoji at its end.
  return /[\uD800-\uDBFF]$/.test(text) ? `${text.slice(0, -1)}あ` : text;
}

/**
 * What one module writes for the text: held to the field's length, or with no
 * length given. `lostItsEnd` is told of a text it cut.
 */
type Redactor = (
  text: string,
  length: number | undefined,
  lostItsEnd?: (field: string) => void,
) => string;

const forge: Redactor = (text, length, lostItsEnd) => {
  const [row] = new ForgeAnonymizer(undefined, 'run-key').anonymize({
    objectApiName: 'Contact',
    records: [{ [FIELD]: text }],
    sourceIds: ['003000000000001AAA'],
    fields: [{ name: FIELD, type: 'textarea', ...(length !== undefined ? { length } : {}) }],
    methods: {},
    everything: true,
    lostItsEnd,
  });
  return String(row[FIELD]);
};

const dataOps: Redactor = (text, length, lostItsEnd) => {
  const engine = new AnonymizationEngine(undefined, 'k'.repeat(64), true);
  const [row] = engine.anonymize(
    [{ Id: '003000000000001AAA', [FIELD]: text }],
    [{ objectApiName: 'Contact', fieldApiName: FIELD, method: 'redact', config: {} }],
    length !== undefined ? new Map([[FIELD, length]]) : undefined,
  );
  for (const field of engine.cut.answered('003000000000001AAA')) lostItsEnd?.(field);
  return String(row[FIELD]);
};

const sync: Redactor = (text, length, lostItsEnd) => {
  const row: Record<string, unknown> = { [FIELD]: text };
  anonymizeSyncRow(
    row,
    [{ name: FIELD, treatment: 'redact', ...(length !== undefined ? { length } : {}) }],
    new DeterministicPseudonymizer('sync-salt'),
    (input) => createHmac('sha256', 'sync-salt').update(`redact|${input}`).digest('hex'),
    [],
    undefined,
    undefined,
    undefined,
    lostItsEnd,
  );
  return String(row[FIELD]);
};

const frozen: Redactor = (text, length, lostItsEnd) => {
  const textsCut = new TextsCutShort();
  const dataset = new FrozenDatasetAnonymizer().anonymize({
    extracted: {
      asOf: '2026-12-01T00:00:00Z',
      unboundedObjects: [],
      fileFields: {},
      recordTypeMap: [],
      objects: [
        {
          objectApiName: 'Contact',
          records: [
            {
              referenceId: 'Contact-000001',
              sourceId: '003000000000001AAA',
              fields: { Id: '003000000000001AAA', [FIELD]: text },
            },
          ],
        },
      ],
    },
    rules: parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: { [`Contact.${FIELD}`]: { generator: 'redact' } },
    }),
    pseudonymizer: new DeterministicPseudonymizer('frozen-salt'),
    datasetVersion: '1.0.0',
    textsCut,
    ...(length !== undefined
      ? { schema: new Map([['Contact', [{ name: FIELD, type: 'textarea', length }]]]) }
      : {}),
  });
  for (const field of Object.keys(textsCut.report().textsCut?.Contact ?? {})) lostItsEnd?.(field);
  return String(dataset.objects[0].records[0].fields[FIELD]);
};

/** What an erasure writes over the text of a record that hangs from theirs. */
const erasure: Redactor = (text, length, lostItsEnd) => {
  const people = new ErasedPeople(
    [
      {
        record: { Id: '003000000000001AAA', LastName: 'Quenneville' },
        masked: { Id: '003000000000001AAA', LastName: 'Erased' },
        rules: [{ objectApiName: 'Contact', fieldApiName: 'LastName', method: 'fake', config: {} }],
      },
    ],
    'erasure-key',
  );
  const { text: written, cut } = people.outOf(text, {
    objectApiName: 'Task',
    field: { name: FIELD, type: 'textarea', ...(length !== undefined ? { length } : {}) },
    hangs: true,
  });
  if (cut) lostItsEnd?.(FIELD);
  return written;
};

/** An address redact writes, with the punctuation a sentence puts after it. */
const WRITTEN_ADDRESS = /^(?:redacted|user)-[0-9a-f]{8}@example\.invalid[,.;]?$/;

describe.each([
  ['Forge', forge],
  ['DataOps', dataOps],
  ['Sync', sync],
  ['Frozen', frozen],
  ['an erasure', erasure],
] as const)('a redacted text in %s', (_module, redact) => {
  it('holds to its field’s length, cut at a word: no address cut in two, no token cut short', () => {
    // Offsets move the cut over every place a word or a token can stand.
    for (let offset = 0; offset < 48; offset++) {
      const text = heldText(offset);
      expect(text).toHaveLength(LENGTH);
      const whole = redact(text, undefined);
      const held = redact(text, LENGTH);

      expect(whole.length, `offset ${offset}`).toBeGreaterThan(LENGTH);
      expect(held.length, `offset ${offset}`).toBeLessThanOrEqual(LENGTH);
      // What is kept is the redaction as it was, up to a space: never a part of a word.
      expect(whole.startsWith(held), `offset ${offset}`).toBe(true);
      expect(/\s/.test(whole.charAt(held.length)), `offset ${offset}: ${held}`).toBe(true);
      for (const address of held.match(/\S*@\S*/g) ?? []) {
        expect(address, `offset ${offset}`).toMatch(WRITTEN_ADDRESS);
      }
      // Every token closes where it opens: "[ACCOUNT" alone is none.
      expect(held, `offset ${offset}`).not.toMatch(/\[[^\]]*$/);
      // The cut leaves out the last word or token, no more.
      expect(held.length, `offset ${offset}`).toBeGreaterThan(LENGTH - 40);
    }
  });

  it.each([
    ['addresses run together by a semicolon', addressList],
    ['a sentence in Japanese', japanese],
  ] as const)(
    'never empties a text with no space, %s: cut at a character, out of any address and pair',
    (_text, heldOf) => {
      for (let offset = 0; offset < 48; offset++) {
        const text = heldOf(offset);
        expect(text).toHaveLength(LENGTH);
        const whole = redact(text, undefined);
        const held = redact(text, LENGTH);

        expect(whole.length, `offset ${offset}`).toBeGreaterThan(LENGTH);
        expect(held.length, `offset ${offset}`).toBeLessThanOrEqual(LENGTH);
        // A word cut emptied the field: what is left out is the address the bound falls in.
        expect(held.length, `offset ${offset}`).toBeGreaterThan(LENGTH - 40);
        expect(whole.startsWith(held), `offset ${offset}`).toBe(true);
        for (const address of whole.matchAll(/redacted-[0-9a-f]{8}@example\.invalid/g)) {
          const [start, end] = [address.index, address.index + address[0].length];
          expect(held.length <= start || held.length >= end, `offset ${offset}: ${held}`).toBe(
            true,
          );
        }
        expect(held, `offset ${offset}`).not.toMatch(/[\uD800-\uDBFF]$/);
      }
    },
  );

  it('tells of the text that lost its end, and of none that fits', () => {
    const contacts = Array.from({ length: 12 }, (_, i) => `u${i}@a.fr`).join('; ');
    const text = `Contacts: ${contacts}. Total due 45 EUR, call back on Monday`;
    const cut: string[] = [];

    const held = redact(text, LENGTH, (field) => cut.push(field));
    expect(held.length).toBeLessThanOrEqual(LENGTH);
    expect(held).not.toContain('Monday');
    expect(cut).toEqual([FIELD]);

    const whole = redact(text, 2_000, (field) => cut.push(field));
    expect(whole).toContain('call back on Monday');
    expect(cut).toEqual([FIELD]);
  });

  it('ends a page it cuts on no half entity and no half tag, and closes what it opened', () => {
    // Accented letters written by their name, and no space: cut at a character.
    const words = Array.from({ length: 7 }, (_, i) => `u${i}@a.fr;&eacute;t&eacute;`).join('');
    for (let offset = 0; offset < 24; offset++) {
      const text = `<div><p>${'w'.repeat(offset)}${words}<b title="x > y">fin</b></p></div>`;
      const held = redact(text, LENGTH + (offset % 7));

      expect(held.length, `offset ${offset}`).toBeLessThanOrEqual(LENGTH + (offset % 7));
      expect(held, `offset ${offset}`).toMatch(/^<div><p>.*<\/p><\/div>$/);
      expect(held.replace(/&eacute;/g, ''), `offset ${offset}`).not.toContain('&');
      expect(held.replace(/<\/?(?:div|p|b)>|<b title="x > y">/g, '')).not.toMatch(/[<>]/);
    }
  });

  it('leaves a text that fits its field as redact made it', () => {
    const text = 'Write to m1@b.fr, acct 1234567.';

    expect(redact(text, LENGTH)).toBe(redact(text, undefined));
    expect(redact(text, LENGTH)).not.toContain('m1@b.fr');
  });
});
