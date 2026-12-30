import { describe, expect, it } from 'vitest';
import {
  acceptUnreadFlag,
  acceptUnreadWords,
  classificationUnreadRefusal,
  unreadClassificationsOf,
  unreadGoesAsReadWords,
  unreadNotAccepted,
  unreadRefusalOfAct,
  unreadWithReasons,
} from './unreadClassification.js';

const NO_ACCESS = 'INSUFFICIENT_ACCESS: insufficient access rights\n on cross-reference id';
const UNREAD = [
  { objectApiName: 'Contact', message: NO_ACCESS },
  { objectApiName: 'Lead', message: 'QUERY_TIMEOUT' },
  { objectApiName: 'Case', message: NO_ACCESS },
];

describe('acceptUnreadWords', () => {
  it('is the flag and the objects, the flag once more past a thousand names', () => {
    const objects = Array.from({ length: 1001 }, (_, i) => `Area_${i}__c`);

    expect(acceptUnreadWords(['Contact', 'Lead'])).toEqual([
      '--accept-unread-classification',
      'Contact,Lead',
    ]);
    expect(acceptUnreadWords(objects)).toEqual([
      '--accept-unread-classification',
      objects.slice(0, 1000).join(','),
      '--accept-unread-classification',
      'Area_1000__c',
    ]);
  });
});

describe('unreadClassificationsOf', () => {
  it('is of the objects the org refused, not of those it classifies nothing of', () => {
    const objects = new Map<string, { refused?: string }>([
      ['Account', {}],
      ['Contact', { refused: NO_ACCESS }],
    ]);

    expect(unreadClassificationsOf({ objects })).toEqual([UNREAD[0]]);
    expect(unreadClassificationsOf(undefined)).toEqual([]);
  });
});

describe('unreadNotAccepted', () => {
  it('holds back the objects no one named, whatever the case of a name', () => {
    expect(unreadNotAccepted(UNREAD)).toEqual(UNREAD);
    expect(unreadNotAccepted(UNREAD, ['contact', ' CASE '])).toEqual([UNREAD[1]]);
    expect(unreadNotAccepted(UNREAD, ['Contact', 'Lead', 'Case', 'Asset'])).toEqual([]);
  });
});

describe('unreadWithReasons', () => {
  it('says each answer of the org once, on one line, with the objects it was given for', () => {
    expect(unreadWithReasons(UNREAD)).toBe(
      'Contact, Case (INSUFFICIENT_ACCESS: insufficient access rights on cross-reference id); ' +
        'Lead (QUERY_TIMEOUT)',
    );
    expect(unreadWithReasons([{ objectApiName: 'Lead', message: ' ' }])).toBe('Lead');
  });
});

describe('classificationUnreadRefusal', () => {
  it("gives the org's reason, what would go as read, the access to give and the flag that accepts the objects", () => {
    expect(classificationUnreadRefusal([UNREAD[1]])).toBe(
      'The source org did not say how it classifies in Setup the fields of Lead (QUERY_TIMEOUT). ' +
        'This run anonymizes, and a field that classification alone names as personal would be ' +
        'written as the source holds it. Give the user the source is read as the permission View ' +
        'Setup and Configuration, then run again; or leave Lead out; or accept that such a field ' +
        'is written as read: --accept-unread-classification Lead.',
    );
    expect(classificationUnreadRefusal(UNREAD)).toContain(
      'or leave them out; or accept that such a field is written as read: ' +
        '--accept-unread-classification Contact,Lead,Case.',
    );
    expect(classificationUnreadRefusal(UNREAD, 'the box of the review')).toMatch(
      /written as read: the box of the review\.$/,
    );
  });

  it('names objects its own flag then accepts', () => {
    const names = acceptUnreadFlag(UNREAD).split(' ')[1].split(',');
    expect(unreadNotAccepted(UNREAD, names)).toEqual([]);
  });
});

describe('unreadRefusalOfAct', () => {
  const refusalOf = (act: 'apexClass' | 'replay' | 'masking' | 'erasure') =>
    unreadRefusalOfAct({ act, org: 'UAT', unread: [UNREAD[1]] });
  const access =
    'Give the user SandForge connects to UAT as the permission View Setup and Configuration, ' +
    'then run again; ';

  it('says of a class what a field that classification alone names would be in it, and that none was written', () => {
    expect(refusalOf('apexClass')).toBe(
      'UAT did not say how it classifies in Setup the fields of Lead (QUERY_TIMEOUT). The class ' +
        'is anonymized, and a field that classification alone names as personal would be written ' +
        `in it as the org holds it. ${access}or accept that such a field is written as read: ` +
        '--accept-unread-classification Lead. No class was written.',
    );
  });

  it('says of a replay that the checkpoint keeps none either, and that the objects can be left out', () => {
    expect(refusalOf('replay')).toBe(
      'The checkpoint keeps no classification of these objects, and UAT did not say how it ' +
        'classifies in Setup the fields of Lead (QUERY_TIMEOUT). This replay masks, and a field ' +
        'that classification alone names as personal would be written as the checkpoint holds ' +
        `it. ${access}or leave Lead out; or accept that such a field is written as the ` +
        'checkpoint holds it: --accept-unread-classification Lead. Nothing was written.',
    );
  });

  it.each([
    ['masking', 'This masking writes over personal fields', 'Nothing was masked.'],
    ['erasure', 'This erasure writes over personal fields', 'Nothing was erased.'],
  ] as const)('says of a %s in place that such a field would stay', (act, what, nothing) => {
    expect(refusalOf(act)).toBe(
      'UAT did not say how it classifies in Setup the fields of Lead (QUERY_TIMEOUT). ' +
        `${what}, and a field that classification alone names as personal would be left as the ` +
        `org holds it. ${access}or accept that such a field is left as it is: ` +
        `--accept-unread-classification Lead. ${nothing}`,
    );
  });

  describe('of a masking the org did not answer which other objects it classifies', () => {
    const masking = { act: 'masking', org: 'UAT', search: NO_ACCESS } as const;
    const said = 'INSUFFICIENT_ACCESS: insufficient access rights on cross-reference id';

    it('says what may be left whole, and that the object is to be named: none is accepted', () => {
      expect(unreadRefusalOfAct({ ...masking, unread: [] })).toBe(
        'UAT did not say which of its other objects hold a field its admin alone classified as ' +
          `personal in Setup (${said}). This masking writes over personal fields, and the records ` +
          `of such an object would be left as the org holds them. ${access}or name the object to ` +
          'mask, one a run: --object <Object>. Nothing was masked.',
      );
    });

    it('says both when it gave the fields of some objects no more, and the line that masks one', () => {
      expect(unreadRefusalOfAct({ ...masking, unread: [UNREAD[1]] })).toBe(
        'UAT did not say how it classifies in Setup the fields of Lead (QUERY_TIMEOUT), nor which ' +
          'of its other objects hold a field its admin alone classified as personal in Setup ' +
          `(${said}). This masking writes over personal fields, and a field that classification ` +
          `alone names as personal would be left as the org holds it. ${access}or name the ` +
          'object to mask, one a run, and accept that such a field is left as it is: ' +
          '--object <Object> --accept-unread-classification <Object>. Nothing was masked.',
      );
    });

    it('gives the place that asks in place of the flags', () => {
      expect(unreadRefusalOfAct({ ...masking, unread: [] }, 'in the step')).toContain(
        '; or name the object to mask, one a run: in the step. Nothing was masked.',
      );
      expect(unreadRefusalOfAct({ ...masking, unread: [UNREAD[1]] }, 'on the page')).toContain(
        '; or accept that such a field is left as it is: on the page. Nothing was masked.',
      );
    });
  });
});

describe('unreadGoesAsReadWords', () => {
  it("says the org's reason, that such a field goes as read, and the access that has it anonymized", () => {
    expect(unreadGoesAsReadWords([UNREAD[1]])).toBe(
      'classification not read for Lead (QUERY_TIMEOUT): a field the source org alone classifies ' +
        'as personal in Setup is written as the source holds it. Give the user the source is ' +
        'read as the permission View Setup and Configuration to have it anonymized',
    );
  });
});
