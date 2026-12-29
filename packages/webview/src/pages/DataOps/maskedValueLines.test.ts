import { afterEach, describe, expect, it } from 'vitest';
import type { DataOpsAnonymizeResponse, MaskedValueInstead } from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { maskedValueLines, methodsInstead } from './maskedValueLines';

type AnsweredObject = DataOpsAnonymizeResponse['payload']['objects'][number];

const contact = (said: Partial<AnsweredObject>): AnsweredObject => ({
  objectApiName: 'Contact',
  total: 200,
  processed: 200,
  failed: 0,
  notMasked: 0,
  ...said,
});

const value = (said: Partial<MaskedValueInstead>): MaskedValueInstead => ({
  field: 'Passport__c',
  method: 'mask',
  by: 'repeats',
  madeUp: 0,
  emptied: 0,
  kept: 0,
  ...said,
});

const lines = (...objects: AnsweredObject[]): string[] => maskedValueLines(i18n.t, objects);

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('maskedValueLines', () => {
  it('names the field that takes each value once, what the records hold there, and the methods it takes', () => {
    expect(lines(contact({ values: [value({ madeUp: 1999 })] }))).toEqual([
      'Contact.Passport__c: Mask writes one value for several records, and the org takes each value once. 1,999 records hold a made-up value there. Method to give the field in a template: Nullify, Hash, Fake.',
    ]);
  });

  it('says what the org’s own rule answered, and which records keep what they held there, by their Ids', () => {
    const said = value({ field: 'Badge__c', by: 'rule', said: 'Badge starts with B', kept: 7 });
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

    expect(lines(contact({ values: [said], keepAValue: 7, keepAValueIds: ids }))).toEqual([
      'Contact.Badge__c: the org refused what Mask writes, with “Badge starts with B”. 7 records keep what they held there, the rest of them masked. Method to give the field in a template: Constant.',
      'Still holding a value in Contact: a, b, c, d, e….',
    ]);
  });

  it('names the records the org refused whole, and says that a resume would have it refuse them again', () => {
    expect(lines(contact({ failed: 1, failedIds: ['a'], failedToStay: 1 }))).toEqual([
      'Refused in Contact: a.',
      'The org would refuse 1 Contact record again for the same reason. Change in the org what refuses it, then resume, or mask it with a rule the org takes.',
    ]);
  });

  it('says nothing of an object the org took as its rules mask it', () => {
    expect(lines(contact({}))).toEqual([]);
  });

  it('gives no method that writes what was refused', () => {
    expect(methodsInstead('hash', 'duplicate', false)).toEqual(['nullify', 'fake']);
    expect(methodsInstead('nullify', 'required', false)).toEqual(['fake', 'hash']);
    expect(methodsInstead('fake', 'picklist', false)).toEqual(['nullify', 'constant']);
    expect(methodsInstead('nullify', 'rule', false)).toEqual(['fake', 'hash']);
  });

  it.each([
    ['fr', fr],
    ['de', de],
    ['es', es],
    ['pt-BR', ptBR],
    ['ja', ja],
  ])('has each of its lines in %s', async (language, bundle) => {
    i18n.addResourceBundle(language, 'translation', bundle);
    const by = ['repeats', 'duplicate', 'too-long', 'picklist', 'required', 'rule', 'format'];
    const all = contact({
      values: by.map((each) =>
        value({ by: each as MaskedValueInstead['by'], said: 'no', madeUp: 2, emptied: 1, kept: 3 }),
      ),
      failed: 2,
      failedIds: ['a', 'b'],
      failedToStay: 2,
      keepAValue: 1,
      keepAValueIds: ['c'],
    });
    const english = lines(all);
    await i18n.changeLanguage(language);
    const said = lines(all);

    expect(said).toHaveLength(english.length);
    for (const [at, line] of said.entries()) {
      expect(line).not.toBe(english[at]);
      expect(line).not.toMatch(/dataops\.|\{\{/);
    }
  });
});
