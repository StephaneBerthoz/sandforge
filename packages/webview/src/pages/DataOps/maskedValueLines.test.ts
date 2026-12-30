import { afterEach, describe, expect, it } from 'vitest';
import type {
  DataOpsAnonymizeResponse,
  MaskedValueAhead,
  MaskedValueInstead,
} from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { maskedValueLines, valuesAheadLines, type MaskingWayBack } from './maskedValueLines';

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
  methods: ['nullify', 'hash', 'fake'],
  ...said,
});

const AHEAD: MaskedValueAhead[] = [
  { field: 'Badge__c', method: 'mask', by: 'repeats', methods: ['nullify'] },
  { field: 'Badge__c', method: 'constant', by: 'too-long', methods: ['nullify'] },
  { field: 'Badge__c', method: 'nullify', by: 'required', methods: ['fake'] },
];

const lines = (...objects: AnsweredObject[]): string[] =>
  maskedValueLines(i18n.t, objects, { resumable: true, valuesKept: true });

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
    const said = value({
      field: 'Badge__c',
      by: 'rule',
      said: 'Badge starts with B',
      kept: 7,
      methods: ['constant'],
    });
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

    expect(lines(contact({ values: [said], keepAValue: 7, keepAValueIds: ids }))).toEqual([
      'Contact.Badge__c: the org refused what Mask writes, with “Badge starts with B”. 7 records keep what they held there, the rest of them masked. Method to give the field in a template: Constant.',
      'Still holding a value in Contact: a, b, c, d, e….',
    ]);
  });

  it('leaves the records the org refused any change of to the line that says what is left to do of them', () => {
    const notAllowed = { records: 1, codes: ['INVALID_OPERATION'], ids: ['a'] };
    expect(lines(contact({ failed: 2, failedIds: ['a', 'b'], notAllowed }))).toEqual([
      expect.stringMatching(/Contact: b\.$/),
    ]);
    expect(lines(contact({ failed: 1, failedIds: ['a'], notAllowed }))).toEqual([]);
  });

  it('names apart the records left as someone changed them, which the org did not refuse', () => {
    const theirs = { changedMeanwhile: 1, changedMeanwhileIds: ['a'] };
    expect(lines(contact({ failed: 2, failedIds: ['a', 'b'], ...theirs }))).toEqual([
      'Refused in Contact: b.',
      '1 Contact record left as someone changed it meanwhile: a. What was typed there is in clear until it is masked.',
    ]);
    expect(lines(contact({ failed: 1, failedIds: ['a'], ...theirs }))).toHaveLength(1);
  });

  it('names the records the org refused whole, and says that a resume would have it refuse them again', () => {
    expect(lines(contact({ failed: 1, failedIds: ['a'], failedToStay: 1 }))).toEqual([
      'Refused in Contact: a.',
      'The org would refuse 1 Contact record again for the same reason. Change in the org what refuses it, then resume, or mask it with a rule the org takes.',
    ]);
  });

  it('names the records the org refused whose text it had taken, redacted already', () => {
    const half = { failed: 2, failedIds: ['a', 'b'], textsAlone: { records: 1, ids: ['a'] } };
    expect(lines(contact(half))).toEqual([
      'Refused in Contact: a, b.',
      'With their text redacted already, their other values as they were, in Contact: a.',
    ]);
  });

  it('sends to a new masking, not to Resume, where no run is left to resume', () => {
    const refused = contact({ failed: 2, failedToStay: 2 });

    expect(maskedValueLines(i18n.t, [refused], { resumable: false, valuesKept: true }).at(-1)).toBe(
      'The org would refuse 2 Contact records again for the same reason. Change in the org what refuses them, then apply the masking again, or mask them with a rule the org takes.',
    );
  });

  it.each<[string, MaskingWayBack, string]>([
    [
      'that Resume masks what was typed and a restore gives the values back, of a run that kept them',
      { resumable: true, valuesKept: true },
      ' What was typed then is in clear until Resume masks it. A restore gives its values back too.',
    ],
    [
      'nothing of a restore, of a run that kept no value',
      { resumable: true, valuesKept: false },
      ' What was typed then is in clear until Resume masks it.',
    ],
    [
      'to look in the org or mask again, where Resume is not offered',
      { resumable: false, valuesKept: true },
      ' What was typed then is in clear: look at it in the org. Applying the masking again masks it. A restore gives its values back too.',
    ],
    [
      'only that what was typed is in clear, while whether a run is left to resume is not known',
      { valuesKept: false },
      ' What was typed then is in clear: look at it in the org.',
    ],
    [
      'neither Resume nor a restore, where the run left neither',
      { resumable: false, valuesKept: false },
      ' What was typed then is in clear: look at it in the org. Applying the masking again masks it.',
    ],
  ])('says of a record that may be masked %s', (_says, left, then) => {
    const refused = contact({ failed: 1, mayBeMasked: 1, mayBeMaskedIds: ['a'] });

    expect(maskedValueLines(i18n.t, [refused], left)).toEqual([
      '1 Contact record may be masked or not (a): the answer to its update was lost, and it was changed in the org before it could go again.' +
        then,
    ]);
  });

  it('says nothing of an object the org took as its rules mask it', () => {
    expect(lines(contact({}))).toEqual([]);
  });

  it('names what to change in the org where a record keeps its value and no method would do', () => {
    const [kept] = lines(contact({ values: [value({ by: 'rule', kept: 1, methods: [] })] }));
    expect(kept).toMatch(
      / For 1 record, no method writes a value the org takes there: change in the org what refuses it, then mask it again\.$/,
    );
    const [madeUp] = lines(contact({ values: [value({ by: 'rule', madeUp: 1, methods: [] })] }));
    expect(madeUp).toMatch(/ 1 record holds a made-up value there\.$/);
  });

  it('says that no method does of the records tried with every value alone', () => {
    const kept = { by: 'rule' as const, methods: [] };
    const [some] = lines(contact({ values: [value({ ...kept, kept: 201, untried: 200 })] }));
    expect(some).toContain(' For 1 record, no method writes a value the org takes there');
    expect(some).toMatch(
      / 200 records that keep their value were not tried with every other one: .+ Mask these on their own, by their Ids, and the run tries them all\.$/,
    );
    const [none] = lines(contact({ values: [value({ ...kept, kept: 200, untried: 200 })] }));
    expect(none).not.toContain('no method writes');
  });

  it('says before a run which rule the org does not take on every record', () => {
    expect(
      valuesAheadLines(i18n.t, [contact({}), { objectApiName: 'Lead', otherValues: AHEAD }]),
    ).toEqual([
      'Lead.Badge__c: Mask can write the same value for several records, and the org takes each value once. A run gives the others a made-up value there. Method to give the field in a template: Nullify.',
      'Lead.Badge__c: Constant writes more characters than the field takes. A run gives each record a made-up value there. Method to give the field in a template: Nullify.',
      'Lead.Badge__c: the org requires a value there. A run gives each record a made-up value there. Method to give the field in a template: Fake.',
    ]);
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
      mayBeMasked: 2,
      mayBeMaskedIds: ['a', 'b'],
      changedMeanwhile: 1,
      changedMeanwhileIds: ['c'],
      keepAValue: 1,
      keepAValueIds: ['c'],
      textsAlone: { records: 1, ids: ['a'] },
    });
    all.values?.push(value({ by: 'rule', kept: 3, untried: 1, methods: [] }));
    const told = (): string[] => [
      ...lines(all),
      ...maskedValueLines(i18n.t, [contact({ failed: 2, failedToStay: 2, mayBeMasked: 2 })], {
        resumable: false,
        valuesKept: false,
      }),
      ...valuesAheadLines(i18n.t, [{ objectApiName: 'Lead', otherValues: AHEAD }]),
    ];
    const english = told();
    await i18n.changeLanguage(language);
    const said = told();

    expect(said).toHaveLength(english.length);
    for (const [at, line] of said.entries()) {
      expect(line).not.toBe(english[at]);
      expect(line).not.toMatch(/dataops\.|\{\{/);
    }
  });
});
