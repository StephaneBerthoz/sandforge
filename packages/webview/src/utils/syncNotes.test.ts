import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { syncNoteKeys } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { runTimeText } from './runTime';
import { syncNoteText } from './syncNotes';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };

const said = (note: string): string => syncNoteText(i18n.t, note);

/** The text of a key, or of its plural forms, in one catalogue. */
function textsOf(catalogue: object, key: string): string[] {
  const at = (path: string): unknown =>
    path
      .split('.')
      .reduce<unknown>((held, part) => (held as Record<string, unknown> | undefined)?.[part], {
        ...catalogue,
      });
  return [key, `${key}_one`, `${key}_other`]
    .map(at)
    .filter((text): text is string => typeof text === 'string');
}

describe('syncNoteText', () => {
  beforeAll(() => {
    i18n.addResourceBundle('fr', 'translation', fr);
    i18n.addResourceBundle('ja', 'translation', ja);
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says a note in the language of the panel, with the count and the names it holds', async () => {
    const note =
      '2 record(s) carry no value in Ext_Id__c: an upsert matches on it, and the target refuses ' +
      'a record without one.';
    expect(said(note)).toBe(
      '2 records carry no value in Ext_Id__c: an upsert matches on it, and the target refuses a ' +
        'record without one.',
    );

    await i18n.changeLanguage('fr');
    expect(said(note)).toBe(
      "2 enregistrements n'ont aucune valeur dans Ext_Id__c : un upsert apparie dessus, et la " +
        "cible refuse un enregistrement qui n'en a pas.",
    );
    expect(said(note.replace('2 record', '1 record'))).toContain("1 enregistrement n'a aucune");

    await i18n.changeLanguage('ja');
    expect(said(note)).toContain('2 件のレコードは Ext_Id__c に値がありません');
  });

  it('says each sentence of a note and each item of a list it holds', async () => {
    await i18n.changeLanguage('fr');

    // What Case and Task hold back, with the bound the read stopped at.
    expect(
      said(
        '3 record(s) of Account the source deleted are kept in the target: records of Case were ' +
          'not all written; the read of Task stopped at the bound of the run, and one that still ' +
          'hangs from them there would be deleted with them. Fix what refused those records; ' +
          'raise that bound (sandforge.sync.maxRecordsPerObject, --max-records-per-object on the ' +
          'command line; 50000 at most) so that the run reads Task whole. Then run again: the ' +
          'deletions are looked for again.',
      ),
    ).toBe(
      '3 enregistrements Account que la source a supprimés sont gardés dans la cible : des ' +
        "enregistrements Case ne seraient pas tous écrits ; la lecture de Task s'est arrêtée à " +
        "la limite de l'exécution. Un enregistrement qui y est encore rattaché serait supprimé " +
        'avec. À faire : corrigez ce qui refuse ces enregistrements ; relevez cette limite ' +
        '(sandforge.sync.maxRecordsPerObject, --max-records-per-object en ligne de commande ; ' +
        "50000 au plus) pour que l'exécution lise Task en entier. Relancez ensuite : les " +
        'suppressions sont cherchées de nouveau.',
    );
  });

  it('names the key that finds the person accounts a key made of Name finds none of', async () => {
    await i18n.changeLanguage('fr');

    const text = said(
      '181 record(s) are person accounts, whose Name Salesforce computes, and hold none in their ' +
        'key (Name): MATCH_KEY_EMPTY, no record of the target can be found by it. Match Account ' +
        'on an External ID field, which both kinds of account can hold, or give the person ' +
        'accounts a configuration of their own, filtered by IsPersonAccount = true and matched ' +
        'on PersonEmail, or on LastName and FirstName.',
    );

    expect(text).toMatch(/^181 enregistrements sont des comptes personnels/);
    expect(text).toContain('IsPersonAccount = true');
    expect(text).toContain('PersonEmail, ou sur LastName et FirstName');
  });

  it('keeps the words an org answered as they came', async () => {
    await i18n.changeLanguage('fr');

    expect(
      said(
        "The source's deletions could not be read, so none was carried; the next run looks for " +
          'them again: INVALID_TYPE: sObject type is not supported.',
      ),
    ).toBe(
      "Les suppressions de la source n'ont pas pu être lues, donc aucune n'est reportée ; la " +
        'prochaine exécution les cherche de nouveau : INVALID_TYPE: sObject type is not supported.',
    );
  });

  it('says a reason of the run itself in the language of the panel, inside the note it is in', async () => {
    await i18n.changeLanguage('fr');

    expect(
      said(
        'The deletion of what the source deleted of Contact failed, some of it maybe done: ' +
          'the target cannot be read here. The next run looks for what is left.',
      ),
    ).toBe(
      'La suppression dans la cible des enregistrements Contact supprimés dans la source a ' +
        'échoué, certains étant peut-être supprimés : cette exécution ne peut pas lire la ' +
        "cible. L'exécution suivante cherche ceux qui restent.",
    );
  });

  it('says when an earlier run began by the day and the minute, on this clock', async () => {
    await i18n.changeLanguage('fr');
    const runAt = '2026-10-14T08:00:00.000Z';

    const text = said(
      `Of the 3 record(s) the run links, 2 would be linked to a copy the run of ${runAt} made: ` +
        'removing that run deletes it.',
    );

    expect(text).toContain(runTimeText(i18n.t, runAt));
    expect(text).not.toContain(runAt);
    expect(text).toMatch(/^Enregistrements que l’exécution lie : 3 ; 2 seraient liés/);
  });

  it('gives a note it does not recognize back as it was written', async () => {
    await i18n.changeLanguage('fr');
    expect(said('A note of a later version.')).toBe('A note of a later version.');
  });

  it.each(Object.entries(LOCALES))('holds the words of every note in %s', (_, catalogue) => {
    const missing = syncNoteKeys().filter((key) => textsOf(catalogue, key).length === 0);
    expect(missing).toEqual([]);
  });

  it('names in each language what the English words name', () => {
    const holes = (text: string): string[] => [...new Set(text.match(/\{\{\w+\}\}/g) ?? [])].sort();
    const other = syncNoteKeys().flatMap((key) =>
      Object.entries(LOCALES).flatMap(([locale, catalogue]) =>
        textsOf(catalogue, key)
          .filter((text) => holes(text).join() !== holes(textsOf(en, key)[0]).join())
          .map(() => `${locale} ${key}`),
      ),
    );
    expect(other).toEqual([]);
  });
});
