import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runOperationKeys, syncOperationKeys } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { operationText } from './operationWords';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };

/** The words one catalogue holds under a key, or nothing. */
const wordsAt = (catalogue: object, key: string): string | undefined => {
  let at: unknown = catalogue;
  for (const name of key.split('.')) at = (at as Record<string, unknown> | undefined)?.[name];
  return typeof at === 'string' ? at : undefined;
};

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

  it('says the runs of the other modules too, a count as the language writes it', async () => {
    await i18n.changeLanguage('fr');
    expect(operationText(i18n.t, 'CSV import 1 record(s) into Contact')).toBe(
      'Import CSV de 1 enregistrement dans Contact',
    );
    expect(operationText(i18n.t, "Rewinding UAT to 'Before the demo'")).toBe(
      'Retour arrière de UAT à Before the demo',
    );
    expect(operationText(i18n.t, 'Anonymized Lead (12401/20831)')).toBe(
      `Masquage de Lead : ${(12401).toLocaleString('fr')} enregistrements sur ${(20831).toLocaleString('fr')}`,
    );
    await i18n.changeLanguage('ja');
    expect(operationText(i18n.t, 'Clone 3 object(s)')).toBe('3 オブジェクトのクローン');
  });

  it('keeps in English a line the panel would say less of, and says it in short elsewhere', async () => {
    const line = 'Skipped Case (parent failed): 3 failed';
    expect(operationText(i18n.t, line)).toBe(line);
    expect(operationText(i18n.t, 'Seed data generation')).toBe('Generation of test data');
    await i18n.changeLanguage('fr');
    expect(operationText(i18n.t, line)).toBe('Case ignoré');
  });

  it('gives back as they came the words of a run nothing recognizes', () => {
    expect(operationText(i18n.t, 'Refreshing the shelf')).toBe('Refreshing the shelf');
  });

  it.each(Object.entries(LOCALES))('holds every wording in %s, with what each names', (_, held) => {
    const holes = (text = ''): string => (text.match(/\{\{\w+\}\}/g) ?? []).sort().join();
    for (const key of [...syncOperationKeys(), ...runOperationKeys()]) {
      const forms = [key, `${key}_one`, `${key}_other`].filter((form) => wordsAt(held, form));
      expect(forms, key).not.toEqual([]);
      for (const form of forms)
        expect(holes(wordsAt(held, form)), form).toBe(holes(wordsAt(en, form)));
    }
  });
});
