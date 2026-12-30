import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { notInEnglish } from './interfaceLanguage';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('notInEnglish', () => {
  it('is false in the language the extension writes in, true in another', async () => {
    expect(notInEnglish()).toBe(false);
    i18n.addResourceBundle('fr', 'translation', { a: 'b' });
    await i18n.changeLanguage('fr');
    expect(notInEnglish()).toBe(true);
  });
});
