import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { MaskedInPart } from '@sandforge/shared';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { maskedInPartWords } from './maskedInPartWords';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});

const LEADS: MaskedInPart = {
  objectApiName: 'Lead',
  records: 8,
  fields: ['Description', 'LastName', 'Email'].map((field) => ({ field, records: 8 })),
};

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('maskedInPartWords', () => {
  it('says how many records are masked in part, and the fields they keep', async () => {
    expect(maskedInPartWords([], t)).toBe('');
    expect(maskedInPartWords([LEADS], t)).toBe(
      '8 records masked in part: Description, LastName and Email kept.',
    );
    await i18n.changeLanguage('fr');
    expect(maskedInPartWords([LEADS], t)).toBe(
      '8 enregistrements masqués en partie : ils gardent Description, LastName et Email.',
    );
  });

  it('says how many keep a field some of them alone do, and names the object where there are several', () => {
    const one = { objectApiName: 'Contact', records: 3, fields: [{ field: 'Phone', records: 2 }] };
    expect(maskedInPartWords([one], t)).toBe('3 records masked in part: Phone (2) kept.');
    expect(maskedInPartWords([{ ...LEADS, fields: LEADS.fields.slice(0, 1) }, one], t)).toBe(
      '11 records masked in part: Lead.Description and Contact.Phone (2) kept.',
    );
  });

  it('names eight fields, and counts the others', () => {
    const fields = Array.from({ length: 10 }, (_, n) => ({ field: `F${n}__c`, records: 1 }));
    expect(maskedInPartWords([{ objectApiName: 'Lead', records: 1, fields }], t)).toBe(
      '1 record masked in part: F0__c, F1__c, F2__c, F3__c, F4__c, F5__c, F6__c, F7__c and 2 ' +
        'more fields kept.',
    );
  });
});
