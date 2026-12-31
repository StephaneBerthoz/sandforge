import { actNote, actNoteKeys, type RunNotice } from '@sandforge/shared';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { actNotesWords } from './actNotesWords';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };
const t = i18n.t.bind(i18n);

/** The words under a key, its plural form of many where it has some. */
function wordsUnder(words: unknown, key: string): string {
  let held = words as Record<string, unknown>;
  const names = key.split('.');
  const last = names.pop() ?? '';
  for (const name of names) held = held[name] as Record<string, unknown>;
  return String(held[last] ?? held[`${last}_other`]);
}

/** What a note may hold, by the name its words give it. */
const SAMPLES: NonNullable<RunNotice['params']> = {
  count: 12_000,
  made: 7,
  object: 'Contact',
  name: 'CaseComment',
  parent: 'Case',
  org: 'Maple UAT',
  field: 'ActivityId',
  fields: 'Contact.Email, Contact.Phone',
  names: 'Contact, Case',
  users: 'Ada, Grace',
  run: '6c0f-12',
  job: '750000000000001',
  since: '2026-12-08T08:10:00Z',
  until: '2026-12-08T08:20:00Z',
  ids: '003000000000001, and 6 more',
  each: '1200 Contact, 3 Account',
  path: '/runs/j1.key.json',
  host: 'maple.my.salesforce.com',
  why: 'QUERY_TIMEOUT: too long',
  user: 'jane.qa@maple.com.uat',
  people: 'jane.qa@maple.com.uat, max.ops@maple.com.uat and 3 more',
  sentBy: '1 and 2',
  thing: 'frozen',
  things: 'QA_Tools, the user itself',
};
/** Each note, with what its English words name. */
const NOTICES: readonly RunNotice[] = actNoteKeys().map((code) => ({
  code,
  params: Object.fromEntries(
    [...wordsUnder(en, code).matchAll(/\{\{(\w+)\}\}/g)].map(([, name]) => {
      const held = name === 'formatted' ? 'count' : name;
      return [held, SAMPLES[held]];
    }),
  ),
  message: 'What the log says of it.',
}));

beforeAll(() => {
  for (const [language, words] of Object.entries(LOCALES)) {
    i18n.addResourceBundle(language, 'translation', words, true, true);
  }
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('actNotesWords', () => {
  it.each(Object.keys(LOCALES))('says each in %s, with what it holds', async (language) => {
    const english = actNotesWords(NOTICES, t);
    await i18n.changeLanguage(language);
    const said = actNotesWords(NOTICES, t);

    expect(said).toHaveLength(NOTICES.length);
    for (const [at, words] of said.entries()) {
      const { code, params = {} } = NOTICES[at];
      expect(words, code).not.toMatch(/\{\{|actNotes\.|removalReasons\.|undefined|^What the log/);
      if (language !== 'en') expect(words, code).not.toBe(english[at]);
      for (const name of [
        'object',
        'name',
        'parent',
        'org',
        'field',
        'run',
        'job',
        'path',
        'why',
      ]) {
        if (name in params) expect(words, code).toContain(String(params[name]));
      }
    }
  });

  it('writes its counts, its lists and its instants as the language does', async () => {
    const [found] = actNotesWords(
      [{ code: 'actNotes.calls.foundRemoval', params: SAMPLES, message: '' }],
      t,
    );
    expect(found).toBe(
      'Found in Maple UAT, kept as written by the run and deleted with its records: ' +
        'Contact (1,200) and Account (3).',
    );
    await i18n.changeLanguage('fr');
    const one = { ...SAMPLES, count: 1 };
    expect(
      actNotesWords([{ code: 'actNotes.typedGiven', params: one, message: '' }], t)[0],
    ).toMatch(
      /^1 enregistrement Contact que quelqu'un a modifié .* contient ce qui a été saisi alors/,
    );
    const [made] = actNotesWords(
      [{ code: 'actNotes.madeUnnamed', params: SAMPLES, message: '' }],
      t,
    );
    expect(made).toContain('(7 : 003000000000001, et 6 de plus)');
    expect(made).not.toContain('2026-12-08T08:10:00Z');
  });

  it('says why an inventory was not saved in the same language', async () => {
    await i18n.changeLanguage('de');
    expect(actNotesWords([actNote('nothing saved: the scheduled jobs were not read')], t)).toEqual([
      'Diese Bestandsaufnahme der geplanten Jobs wurde nicht gespeichert: Die geplanten Jobs ' +
        'wurden nicht gelesen',
    ]);
  });

  it('gives one it has no words for as it came, and the same one once', async () => {
    await i18n.changeLanguage('es');
    const unknown = actNote('The org is asleep.');
    expect(actNotesWords([unknown, unknown], t)).toEqual(['The org is asleep.']);
  });

  it('gives what the org said without the statement it quotes, in a note with words or none', () => {
    const quoted =
      'INVALID_FIELD: SELECT Id, Level__c FROM Contact ^ ERROR at Row:1:Column:12 ' +
      "No such column 'Level__c' on entity 'Contact'";
    const without = "INVALID_FIELD: No such column 'Level__c' on entity 'Contact'";

    expect(actNotesWords([actNote(`Nobody read it: ${quoted}`)], t)).toEqual([
      `Nobody read it: ${without}`,
    ]);
    const [worded] = actNotesWords(
      [{ code: 'actNotes.users.accessUnread', params: { ...SAMPLES, why: quoted }, message: '' }],
      t,
    );
    expect(worded).toContain(without);
    expect(worded).not.toContain('SELECT');
  });
});
