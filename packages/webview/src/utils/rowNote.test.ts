import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { rowNoteKeys } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { rowNoteText } from './rowNote';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };
const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});

/** The texts one catalogue holds under a key, its plural forms among them. */
function textsAt(catalogue: { common: object }, key: string): string[] {
  const held = (catalogue.common as Record<string, unknown>).rowNote as Record<string, string>;
  const name = key.replace('common.rowNote.', '');
  return [name, `${name}_one`, `${name}_other`].flatMap((form) => held[form] ?? []);
}

describe('rowNoteText', () => {
  beforeAll(() => {
    i18n.addResourceBundle('fr', 'translation', fr);
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says in the interface language a row sent again for a lock, and keeps what the target said', async () => {
    await i18n.changeLanguage('fr');
    const note =
      "Renvoyé 3 fois, après une attente chaque fois plus longue : la cible n'a toujours pas pu " +
      "verrouiller un enregistrement dont l'écriture avait besoin.";
    expect(
      rowNoteText(
        t,
        'Sent again 3 times, the target still could not lock a record the write needed.',
      ),
    ).toBe(note);
    expect(
      rowNoteText(
        t,
        `${LOCKED} — sent again 3 times, waiting longer each time: the target still could not ` +
          'lock a record the write needed',
      ),
    ).toBe(`${LOCKED} — ${note}`);
  });

  it('says what a row went again without, with the refusal as the target wrote it', async () => {
    await i18n.changeLanguage('fr');
    expect(
      rowNoteText(t, 'Sent again without Phone, Fax after the first refusal: CODE: Reason.'),
    ).toBe('Renvoyé sans Phone, Fax, après ce refus : CODE: Reason.');
    expect(
      rowNoteText(t, 'Sent again with Tier__c set to "Silver" after the first refusal: CODE: R.'),
    ).toBe('Renvoyé avec Tier__c = "Silver", après ce refus : CODE: R.');
  });

  it('says each note of a line that holds two, and joins them as they came', async () => {
    await i18n.changeLanguage('fr');
    const limit = 'Not sent in smaller calls: what the org has left today allowed the run none.';
    expect(rowNoteText(t, `CODE: R. ${limit} ${limit}`)).toBe(
      `CODE: R. ${fr.common.rowNote.limitNone} ${fr.common.rowNote.limitNone}`,
    );
  });

  it('says a rule read by its words in as many sentences as the run tells of it', async () => {
    await i18n.changeLanguage('fr');
    expect(
      rowNoteText(
        t,
        'CODE: Refused — Validation rule No_Example of the target refused the row without naming ' +
          'a field. It reads Email, which the run wrote unreachable: none of the other forms that ' +
          'reach no one was taken, and the target requires Email.',
      ),
    ).toBe(
      'CODE: Refused — La règle de validation No_Example de la cible a refusé la ligne sans ' +
        "nommer de champ. Elle lit ce que l'exécution a rendu injoignable : Email. Aucune des autres " +
        "formes qui ne joignent personne n'a été acceptée, et la cible exige Email.",
    );
  });

  it('gives back any other line as it came', async () => {
    await i18n.changeLanguage('fr');
    expect(rowNoteText(t, LOCKED)).toBe(LOCKED);
  });

  it.each(Object.entries(LOCALES))('holds every note in %s, with what each names', (_, held) => {
    const holes = (text: string): string[] => [...new Set(text.match(/\{\{\w+\}\}/g) ?? [])].sort();
    for (const key of rowNoteKeys()) {
      const said = textsAt(held, key).at(-1) ?? '';
      expect(said, key).not.toBe('');
      expect(holes(said), key).toEqual(holes(textsAt(en, key).at(-1) ?? ''));
    }
  });
});
