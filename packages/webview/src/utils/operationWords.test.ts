import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { syncOperationKeys } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { operationText } from './operationWords';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };

/** The words of Live Operations for a Sync, in one catalogue, by the key after its last dot. */
const wordsOf = (catalogue: object): Record<string, string> =>
  (catalogue as typeof en).monitor.liveOps.sync;

describe('operationText', () => {
  beforeAll(() => {
    i18n.addResourceBundle('fr', 'translation', fr);
    i18n.addResourceBundle('ja', 'translation', ja);
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says a run and its step in the language of the panel, the counts and the object kept', async () => {
    const removal =
      'Deleting 1 record(s) and file(s) a Sync run created, and giving 3 record(s) it wrote over ' +
      'or deleted their values back';
    await i18n.changeLanguage('fr');
    expect(operationText(i18n.t, removal)).toBe(
      'Retrait de 1 enregistrement ou fichier créé par une exécution de Sync, et valeurs rendues ' +
        "à ceux qu'elle a écrasés ou supprimés (3)",
    );
    expect(operationText(i18n.t, 'Taking the checkpoint first (40%)')).toBe(
      "Prise du point de contrôle d'abord (40 %)",
    );

    await i18n.changeLanguage('ja');
    expect(operationText(i18n.t, 'Case: Copying file 2 of 9 (1.3 KB)')).toBe(
      'Case: ファイル 2/9 をコピー中 (1.3 KB)',
    );
  });

  it('gives back as they came the words of a run nothing recognizes', () => {
    expect(operationText(i18n.t, 'Clone 3 object(s)')).toBe('Clone 3 object(s)');
  });

  it.each(Object.entries(LOCALES))('holds every wording in %s, with what each names', (_, held) => {
    const words = wordsOf(held);
    const english = wordsOf(en);
    const holes = (text: string): string => (text.match(/\{\{\w+\}\}/g) ?? []).sort().join();
    for (const key of syncOperationKeys()) {
      const name = key.slice('monitor.liveOps.sync.'.length);
      const forms = [name, `${name}_one`, `${name}_other`].filter((form) => form in words);
      expect(forms, key).not.toEqual([]);
      for (const form of forms) expect(holes(words[form]), form).toBe(holes(english[form]));
    }
  });
});
