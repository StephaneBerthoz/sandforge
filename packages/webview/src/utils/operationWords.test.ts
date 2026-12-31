import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runLineKeys, syncOperationKeys } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { formatNumber } from './formatters';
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
    for (const [language, held] of Object.entries(LOCALES)) {
      if (language !== 'en') i18n.addResourceBundle(language, 'translation', held);
    }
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
      'Suppression de 1 enregistrement ou fichier créé par une exécution de Sync, et valeurs rendues ' +
        "à ceux qu'elle a écrasés ou supprimés (3)",
    );
    expect(operationText(i18n.t, 'Taking the checkpoint first (40%)')).toBe(
      "Création du point de contrôle d'abord (40 %)",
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
      `Masquage de Lead, enregistrements : ${(12401).toLocaleString('fr')} sur ${(20831).toLocaleString('fr')}`,
    );
    await i18n.changeLanguage('ja');
    expect(operationText(i18n.t, 'Clone 3 object(s)')).toBe('3 オブジェクトのクローン');
  });

  it('writes one of a thing as one, and several as several', async () => {
    const line = (count: number) =>
      operationText(i18n.t, `Skipped Case (parent failed): ${count} not sent`);
    await i18n.changeLanguage('fr');
    expect(line(1)).toContain('1 non envoyé');
    expect(line(1)).not.toContain('envoyés');
    expect(line(3)).toContain('3 non envoyés');
    await i18n.changeLanguage('es');
    expect(line(1)).toMatch(/1 no enviado(?!s)/);
  });

  it('keeps in English a line its name says less of', () => {
    const line = 'Skipped Case (parent failed): 3 failed';
    expect(operationText(i18n.t, line)).toBe(line);
    expect(operationText(i18n.t, 'Seed data generation')).toBe('Generation of test data');
  });

  /** Lines of a run that did not go through whole, with what must be read of each: its counts. */
  const NOT_WHOLE: ReadonlyArray<readonly [line: string, counts: readonly number[]]> = [
    [
      'Completed Account: 38 succeeded, 7 linked to records already in the target, 12 failed',
      [38, 7, 12],
    ],
    ['Account, page 3: 2000 succeeded, 500 failed', [3, 2000, 500]],
    ['Stopped Contact: 200 succeeded, 0 failed, 631 not sent', [200, 0, 631]],
    ['Skipped Case (parent failed): 4 failed', [4]],
    [
      'Held back Quote, nothing written, 26 failed: every record needs Account, excluded from this run.',
      [26],
    ],
    ['Failed all Contact records: 44 failed', [44]],
    ['Failed all Contact records: 44 failed, 30 of them never sent', [44, 30]],
    ['Sent no Contact record: 46 not sent, 2 of them held back for want of their parent', [46, 2]],
    ['3/4 Contact records failed (>50%), 2 of them held back for want of their parent', [3, 4, 2]],
    ['Copied 8 files of 9, 1 failed', [8, 9, 1]],
    ['Pass 2 (cycle FK update): 3/9 resolved; cancelled with 6 not sent', [3, 9, 6]],
    [
      'Purge: 3 deleted, 2 deactivated, 1 failed, 5 not purged: the load was cancelled first',
      [3, 2, 1, 5],
    ],
    [
      'Contact: 10 inserted, 2 reused, 4 duplicates skipped, 1 failed, 5 not inserted: the load failed — BOOM',
      [10, 2, 4, 1, 5],
    ],
    ['Statuses: 3 applied, 2 refused', [3, 2]],
    ['Mapped RecordType via reference-data lookup: 14 resolved, 3 unmatched', [14, 3]],
    [
      'EmailMessage after their task: 12 inserted, 0 reused, 0 duplicates skipped, 7 failed',
      [12, 0, 7],
    ],
    [
      '[waiting] Contact: a call never reached the target (UAT is down). Sent again in 5 s (1 of 6).',
      [5, 1, 6],
    ],
  ];

  describe.each(Object.keys(LOCALES).filter((language) => language !== 'en'))(
    'in %s',
    (language) => {
      beforeEach(async () => {
        await i18n.changeLanguage(language);
      });

      it.each(NOT_WHOLE)('keeps the counts of "%s"', (line, counts) => {
        const said = operationText(i18n.t, line);
        expect(said).not.toBe(line);
        const read = (said.match(/\d{1,3}(?:[.,\u00a0\u202f]\d{3})+|\d+/g) ?? []).map((n) =>
          n.replace(/\D/g, ''),
        );
        for (const count of counts) {
          expect(read, `${said}: ${count}`).toContain(formatNumber(count).replace(/\D/g, ''));
        }
        expect(said).not.toMatch(/succeeded|failed|not sent|held back|cancelled|resolved/);
      });

      it.each([
        'Completed CaseTeamMember: 3 succeeded, 2 failed, 2 of them held back, naming a user the ' +
          'target has nobody for (--owners same finds one of the same username, --owner-map ' +
          'gives another)',
        'Completed Order__c: 3 succeeded, 0 failed, picklist values not written as read: Status__c ' +
          'on 1 row: "Old" not allowed for record type Retail, replaced by "New", the default of ' +
          'record type Retail',
        'Completed Contact: 3 succeeded, 0 failed, picklist values not written as read: ' +
          'Gender__c on 3 rows: emptied by the anonymization, replaced by "X", the first value of ' +
          'its list: the field is required and has no default there',
        "Completed Event: 4 succeeded, 0 failed, 1 copy in an invitee's calendar left out: the " +
          'platform makes one for each user invited in the target',
      ])('says to its end, leaving no word of English, "%s"', (line) => {
        const said = operationText(i18n.t, line).replace(/--owners same|--owner-map/g, '');
        expect(said).not.toMatch(
          /\b(of|the|them|held|naming|values|written|replaced|emptied|default|copy|platform|invited)\b/,
        );
      });

      it('says why an object was skipped, each reason in its own words', () => {
        const reasons = [
          '(parent failed)',
          '(excluded)',
          '(out of scope: no parent in cache and not the root)',
          '(target org rejects inserts on this entity)',
          '(not in the target org)',
          '(target org rejects inserts on this entity; the clone holds none of its records)',
          '(not in the target org; the source holds none of its records under what the run read)',
          '(not in the target org; nothing the run read names its records)',
        ].map((why) => operationText(i18n.t, `Skipped Case ${why}`));
        expect(new Set(reasons).size).toBe(reasons.length);
        const skipped = i18n.t('monitor.liveOps.forge.step.skipped', { apiName: 'Case' });
        for (const said of reasons) {
          expect(said.startsWith(skipped)).toBe(true);
          expect(said.length).toBeGreaterThan(skipped.length + 2);
          expect(said).not.toMatch(/target org|parent failed|excluded|scope|the run/);
        }
      });

      it('says how a load ended: whole, with errors, in part, or not at all', () => {
        const ends = ['completed', 'completed-with-errors', 'partial', 'failed'].map((status) =>
          operationText(i18n.t, `Load ${status}`),
        );
        expect(new Set(ends).size).toBe(ends.length);
        expect(ends.join()).not.toMatch(/completed|partial\b|failed|errors/);
      });

      it('ends on what the org said, as it said it', () => {
        const said = operationText(i18n.t, 'Error on Contact: INVALID_FIELD: No such column (400)');
        expect(said).toMatch(/^.*Contact.* — INVALID_FIELD: No such column \(400\)$/);
      });
    },
  );

  it('gives back as they came the words of a run nothing recognizes', () => {
    expect(operationText(i18n.t, 'Refreshing the shelf')).toBe('Refreshing the shelf');
  });

  it.each(Object.entries(LOCALES))('holds every wording in %s, with what each names', (_, held) => {
    const holes = (text = ''): string => (text.match(/\{\{\w+\}\}/g) ?? []).sort().join();
    for (const key of [...syncOperationKeys(), ...runLineKeys()]) {
      const forms = [key, `${key}_one`, `${key}_other`].filter((form) => wordsAt(held, form));
      expect(forms, key).not.toEqual([]);
      for (const form of forms)
        // A singular English has no need of names what its key names.
        expect(holes(wordsAt(held, form)), form).toBe(holes(wordsAt(en, form) ?? wordsAt(en, key)));
    }
  });
});
