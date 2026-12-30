import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { resumeRefusalKeys } from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { localInstant } from '../../utils/formatters';
import { resumeNotOfferedWords, resumeReasonWords, resumeRefusedWords } from './resumeRefusal';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };
const HEAD = 'No resume carries on the last masking run of tpl-1 on 00D000000000001AAA';
const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});

/** The words one catalogue holds under a key, or nothing. */
const wordsAt = (catalogue: object, key: string): string | undefined => {
  let at: unknown = catalogue;
  for (const name of key.split('.')) at = (at as Record<string, unknown> | undefined)?.[name];
  return typeof at === 'string' ? at : undefined;
};

describe('why no resume carries a masking on, on the page', () => {
  beforeAll(() => {
    i18n.addResourceBundle('fr', 'translation', fr);
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says the reason in the interface language, a count and a date as it writes them', async () => {
    await i18n.changeLanguage('fr');
    expect(
      resumeNotOfferedWords(
        `${HEAD}: its snapshot m1-snapshot no longer gives back the values of the records left ` +
          'to mask (its file holds 1200 of the 2500 Contact record(s) it kept), and nothing ' +
          'could give them back once written over. The resume masked nothing; Apply masks ' +
          'every record of its objects again.',
        t,
      ),
    ).toBe(
      '« Reprendre » n’est pas proposé pour la dernière exécution de ce modèle. Son instantané ' +
        'm1-snapshot ne rend plus les valeurs des enregistrements restant à masquer : son ' +
        `fichier contient ${(1200).toLocaleString('fr')} Contact sur les ` +
        `${(2500).toLocaleString('fr')} qu'il avait gardés. Rien ne pourrait les rendre une ` +
        'fois écrasées. « Appliquer » masque de nouveau chaque enregistrement de ses objets.',
    );

    const at = '2026-10-05T10:20:30.000Z';
    expect(
      resumeReasonWords(
        `${HEAD} while it goes on: run run-2 began writing at ${at}, in process 4242, alive. ` +
          'Its end says where it stopped. The resume masked nothing.',
        t,
      ),
    ).toBe(
      `L'exécution run-2 a commencé à écrire le ${localInstant(at)} dans le processus 4242, ` +
        "toujours en vie : sa fin dira où elle s'est arrêtée.",
    );
  });

  it('names the fields the org hides, and those the user may not edit', async () => {
    await i18n.changeLanguage('fr');
    const said = resumeNotOfferedWords('The template "Ours" masks Contact.Email, which…', t, {
      fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
      objectsNotCovered: [],
    });
    expect(said).toContain('Ce modèle masque Contact.Email');
    expect(said).not.toContain('Ours');
    expect(
      resumeNotOfferedWords('CRUD_FLS_DENIED: nothing was written, …', t, {
        fieldsNotFound: [],
        objectsNotCovered: [],
        notWritable: ['Lead.Phone'],
      }),
    ).toContain('ne peut pas modifier Lead.Phone');
  });

  it('gives back a reason nothing recognizes as it came', () => {
    expect(resumeNotOfferedWords('Its slice 2 is gone.', t)).toBe(
      'Resume is not offered for the last run of this template. Its slice 2 is gone.',
    );
  });

  it('says a resume asked for and refused, and leaves any other error to its own words', async () => {
    await i18n.changeLanguage('fr');
    const here = `${HEAD} while it goes on here: its end says where it stopped. The resume masked nothing.`;
    expect(resumeRefusedWords('NOTHING_TO_RESUME', here, t)).toBe(
      "« Reprendre » n’est pas proposé pour la dernière exécution de ce modèle. Elle est encore en cours ici : sa fin dira où elle s'est arrêtée.",
    );
    expect(resumeRefusedWords('QUERY_ERROR', here, t)).toBeUndefined();
    expect(resumeRefusedWords('SNAPSHOT_DAMAGED', 'Snapshot m1 is short.', t)).toBeUndefined();
    expect(resumeRefusedWords('NOTHING_TO_RESUME', null, t)).toBeUndefined();
  });

  it.each(Object.entries(LOCALES))('holds every reason in %s, with what each names', (_, held) => {
    const holes = (text = ''): string[] => [...new Set(text.match(/\{\{\w+\}\}/g) ?? [])].sort();
    for (const key of resumeRefusalKeys()) {
      const said = wordsAt(held, key);
      expect(said, key).toBeTruthy();
      expect(holes(said), key).toEqual(holes(wordsAt(en, key)));
    }
  });
});
