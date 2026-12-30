import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyingReasonKeys, type RunNotice } from '@sandforge/shared';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../../i18n';
import de from '../../../i18n/locales/de.json';
import en from '../../../i18n/locales/en.json';
import es from '../../../i18n/locales/es.json';
import fr from '../../../i18n/locales/fr.json';
import ja from '../../../i18n/locales/ja.json';
import ptBR from '../../../i18n/locales/pt-BR.json';
import { EMPTY_NOTICE_KEYS, emptyNotesWords, emptyReasonText, hardUnreadWords } from './emptyNotes';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };
const t = i18n.t.bind(i18n);
const HOST = 'What the log says of it.';
const ORDER = '801000000000001AAA';
const notice = (code: string, params?: RunNotice['params']): RunNotice => ({
  code,
  ...(params ? { params } : {}),
  message: HOST,
});
const count = { count: 12_000, formatted: 12_000 };
/** Each code, with what its words hold. */
const NOTICES: readonly RunNotice[] = [
  notice('EMPTY_ALL_KEPT'),
  notice('EMPTY_DIRECT_RELATIONS_STAY'),
  notice('EMPTY_DRAFTS_SAID', {
    object: 'Order',
    records: `${ORDER} (Activated)`,
    reason: 'Status set to Draft for the delete, and not read back to be restored: ECONNRESET',
  }),
  notice('EMPTY_JOBS_RUNNING', count),
  notice('EMPTY_JOURNAL_UNWRITTEN', { reason: 'ENOSPC' }),
  notice('EMPTY_NOTHING_LEFT'),
  notice('EMPTY_OBJECT_SAID', { object: 'Order', reason: 'ECONNRESET' }),
  notice('EMPTY_PASS_UNREAD', { object: 'Contact', reason: 'QUERY_TIMEOUT' }),
  notice('EMPTY_RECORD_SAID', { object: 'Order', record: ORDER, reason: 'ECONNRESET' }),
  notice('EMPTY_REFUSED_AGAIN', count),
  notice('EMPTY_SINCE_UNREAD', { object: 'Case', reason: 'QUERY_TIMEOUT' }),
  notice('UNDO_BACK_IN_DRAFT', { object: 'Order', records: ORDER, ...count }),
  notice('UNDO_BACK_IN_DRAFT_MORE', { object: 'Order', records: ORDER, ...count, more: 11_999 }),
  notice('UNDO_DRAFTS_UNREAD', { object: 'Order', reason: 'QUERY_TIMEOUT' }),
  notice('UNDO_NEVER_ALONE_NOT_READ_AGAIN', { object: 'AccountContactRelation', max: 20_000 }),
  notice('UNDO_NEVER_ALONE_PARENTS_UNREAD', {
    object: 'AccountContactRelation',
    reason: 'QUERY_TIMEOUT',
  }),
  notice('UNDO_NOT_READ_AGAIN', { object: 'Contact', max: 20_000 }),
  notice('UNDO_PARENTS_UNREAD', { object: 'Contact', reason: 'QUERY_TIMEOUT' }),
  notice('UNDO_STATUSES_GIVEN_BACK', { object: 'Order', ...count }),
  notice('UNDO_STATUSES_TO_GIVE_BACK', { object: 'Order', ...count }),
];

beforeAll(() => {
  for (const [language, words] of Object.entries(LOCALES)) {
    i18n.addResourceBundle(language, 'translation', words, true, true);
  }
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('emptyNotesWords', () => {
  it('has words for every code an emptying or its undo notes, and this test plays each', () => {
    const written = readFileSync(
      join(__dirname, '../../../../../extension/src/modules/dataops/empty/emptyNotices.ts'),
      'utf8',
    );
    const codes = new Set([...written.matchAll(/'((?:EMPTY|UNDO)_[A-Z_]+)'/g)].map(([, c]) => c));
    expect(Object.keys(EMPTY_NOTICE_KEYS).sort()).toEqual([...codes].sort());
    expect(NOTICES.map(({ code }) => code)).toEqual([...codes].sort());
  });

  it.each(Object.keys(LOCALES))('says each in %s, with what it holds', async (language) => {
    const english = emptyNotesWords(NOTICES, t);
    await i18n.changeLanguage(language);
    const said = emptyNotesWords(NOTICES, t);

    expect(new Set(said).size).toBe(NOTICES.length);
    for (const [at, words] of said.entries()) {
      const { code, params } = NOTICES[at];
      expect(words).not.toMatch(/\{\{|dataopsEmpty\.|removalReasons\.|^What the log says/);
      // An object's words alone are the org's in every language, but for how its name is set apart.
      if (language !== 'en' && !/^EMPTY_(?:OBJECT|RECORD)_SAID$/.test(code)) {
        expect(words).not.toBe(english[at]);
      }
      for (const held of [params?.object, params?.record, params?.records]) {
        if (held !== undefined) expect(words).toContain(held);
      }
      if (params?.reason !== undefined) expect(words).toMatch(/ECONNRESET|ENOSPC|QUERY_TIMEOUT/);
      if (params?.count !== undefined) expect(words).toMatch(/12[\s.,]000/u);
      if (params?.more !== undefined) expect(words).toMatch(/11[\s.,]999/u);
    }
  });

  it('says in German that what the jobs still delete sets off the automation, one or several', async () => {
    await i18n.changeLanguage('de');
    const running = (jobs: number): string[] =>
      emptyNotesWords([notice('EMPTY_JOBS_RUNNING', { count: jobs, formatted: jobs })], t);
    expect(running(1)[0]).toMatch(
      /was der Job ab jetzt löscht, löst die Automatisierung der Org aus\.$/,
    );
    expect(running(2)[0]).toMatch(
      /was die Jobs ab jetzt löschen, löst die Automatisierung der Org aus\.$/,
    );
  });

  it('says the reason a note holds in the same language', async () => {
    await i18n.changeLanguage('fr');
    expect(
      emptyNotesWords(
        [
          notice('EMPTY_RECORD_SAID', {
            object: 'Order',
            record: ORDER,
            reason: 'Status set to Draft for the delete, then back to Activated.',
          }),
        ],
        t,
      ),
    ).toEqual([
      `Order ${ORDER} : Statut passé à Draft pour la suppression, puis remis à Activated.`,
    ]);
  });

  it.each([
    [
      'en',
      `Order: Status set to Draft for the delete, and not read back to be restored: ECONNRESET. Set to Draft, with the status each had: ${ORDER} (Activated).`,
    ],
    [
      'fr',
      `Order : Statut passé à Draft pour la suppression, et pas relu pour être rétabli : ECONNRESET. Remis en Brouillon, avec le statut que chacun avait : ${ORDER} (Activated).`,
    ],
    [
      'ja',
      `Order: 削除のために状況を Draft にしましたが、元に戻すための読み直しができませんでした: ECONNRESET。 ドラフトにしたレコードと、それぞれの元の状況: ${ORDER} (Activated)。`,
    ],
  ])('ends the reason in %s before it names the records set to Draft', async (language, said) => {
    await i18n.changeLanguage(language);
    const drafts = (why: string): string[] =>
      emptyNotesWords(
        [
          notice('EMPTY_DRAFTS_SAID', {
            object: 'Order',
            records: `${ORDER} (Activated)`,
            reason: `Status set to Draft for the delete, and not read back to be restored: ${why}`,
          }),
        ],
        t,
      );
    expect(drafts('ECONNRESET')).toEqual([said]);
    // One the org ended itself takes no second one.
    expect(drafts('The org gave no answer.')).toEqual([
      said.replace(/ECONNRESET[.。]/u, 'The org gave no answer.'),
    ]);
  });

  it('says a masking left stopped as the notifications do, and a change that stopped the run as a refusal', async () => {
    await i18n.changeLanguage('fr');
    expect(
      emptyNotesWords(
        [notice('MASKING_SET_MASKS_AGAIN', { set: 'set-1', count: 2, formatted: 2 })],
        t,
      ),
    ).toEqual([expect.stringContaining('Le masquage par tranches set-1 est encore ouvert')]);
  });

  it("shows the extension's sentence for a code it does not know, and nothing for none", () => {
    expect(emptyNotesWords([notice('NOT_KNOWN_HERE')], t)).toEqual([HOST]);
    expect(emptyNotesWords(undefined, t)).toEqual([]);
  });
});

describe('emptyReasonText', () => {
  it.each(Object.entries(LOCALES))('has every reason in %s', (_language, words) => {
    const groups = words.dataopsEmpty as unknown as Record<string, Record<string, unknown>>;
    for (const key of emptyingReasonKeys()) {
      const [, group, name] = key.split('.');
      expect(groups[group][name] ?? groups[group][`${name}_other`], key).toBeTruthy();
    }
  });

  it('says one of ours in the interface language, its numbers and plural too', async () => {
    await i18n.changeLanguage('fr');
    expect(
      emptyReasonText(
        '1200 more refused record(s) were counted, not kept for a second try: the reasons given ' +
          'are those of the records kept.',
        t,
      ),
    ).toMatch(/^1\s200 autres enregistrements refusés ont été comptés/u);
    expect(
      emptyReasonText(
        "The target's automation hit a Salesforce limit on a call of 116: sent 58 at a time, 1 call more.",
        t,
      ),
    ).toBe(
      "L'automatisation de l'org a atteint une limite Salesforce sur un appel de 116 : envoyés par 58, 1 appel de plus.",
    );
    expect(
      emptyReasonText(
        'Ledger_Trigger (before delete) hit Too many SOQL queries on a call of 116: 3 calls more.',
        t,
      ),
    ).toBe(
      'Ledger_Trigger (before delete) a atteint Too many SOQL queries sur un appel de 116 : 3 appels de plus.',
    );
  });

  it('says a reason held in another in that language too, one an emptying alone gives', async () => {
    await i18n.changeLanguage('fr');
    expect(
      emptyReasonText(
        'Not deleted for good: the job was not handed over — The org gave no answer for it.',
        t,
      ),
    ).toMatch(/L'org n'a donné aucune réponse pour lui\.$/);
  });

  it("leaves the org's own words as they came", async () => {
    await i18n.changeLanguage('fr');
    const said = 'DELETE_FAILED: a Case still names it in AccountId';
    expect(emptyReasonText(said, t)).toBe(said);
  });
});

describe('hardUnreadWords', () => {
  it('says once that the permission was not read, whoever said it', async () => {
    await i18n.changeLanguage('fr');
    const said =
      "Grisé : impossible de lire si vous avez l'autorisation Bulk API Hard Delete (QUERY_TIMEOUT).";
    expect(hardUnreadWords('QUERY_TIMEOUT', t)).toBe(said);
    expect(
      hardUnreadWords(
        'whether the user has Bulk API Hard Delete could not be read: QUERY_TIMEOUT',
        t,
      ),
    ).toBe(said);
  });

  it('gives the code of a refusal and why, never the statement it quotes', async () => {
    await i18n.changeLanguage('en');
    const refused =
      "INVALID_FIELD: \nSELECT PermissionsBulkApiHardDelete FROM UserPermissionAccess\n       ^\nERROR at Row:1:Column:8\nNo such column 'PermissionsBulkApiHardDelete'.";
    expect(hardUnreadWords(refused, t)).toBe(
      'Greyed out: whether you have Bulk API Hard Delete could not be read ' +
        "(INVALID_FIELD: No such column 'PermissionsBulkApiHardDelete'.).",
    );
  });
});
