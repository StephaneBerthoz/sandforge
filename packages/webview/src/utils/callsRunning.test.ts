import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { callsRunningKeys } from '@sandforge/shared';

import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { callsHoldWords, restoreHeldText } from './callsRunning';
import { localInstant } from './formatters';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});
const CODE = 'RESTORE_CALL_UNDERWAY';
const UNTIL = '2026-01-05T14:10:00Z';
const REFUSED =
  'The Sync run run-1 stopped as it was writing over records this backup holds, and the org may ' +
  'still be writing them, which would put its values back over the restored ones. Nothing was ' +
  'restored. 1200 Contact record(s): their update got no answer: the org may still be running ' +
  'it, which Salesforce lets last ten minutes at most, and what it writes would come after this ' +
  `read: ask again from ${UNTIL}, in about 9 minute(s). 3 Account record(s): Bulk API job ` +
  '750000000000001AAA is still writing them in the org: ask again once it has ended';

const CONTACTS = {
  objectApiName: 'Contact',
  rows: 200,
  sentAt: '2026-01-05T14:00:00.000Z',
  until: UNTIL,
};
/** Another call of contacts, sent and over later. */
const LATER = {
  ...CONTACTS,
  rows: 1000,
  sentAt: '2026-01-05T14:01:30.000Z',
  until: '2026-01-05T14:11:30Z',
};

describe('what waits for the calls an org may still be running, on a page in French', () => {
  beforeEach(async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
  });
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says whose calls a restore waits for, and each of them, at the reader’s clock', () => {
    const said = restoreHeldText(CODE, REFUSED, t);
    expect(said).toContain("L'exécution Sync pour laquelle cette sauvegarde a été prise");
    expect(said).toContain("Rien n'a été restauré.");
    expect(said).toMatch(/Contact \(1\s200\) : l'appel qui les portait n'a pas reçu de réponse/);
    expect(said).toContain(`à partir du ${localInstant(UNTIL, 'medium')}, dans 9 min environ.`);
    expect(said).toContain('Account (3) : le job Bulk API 750000000000001AAA, qui les porte');
    expect(said).not.toContain('record(s)');
  });

  it('says each run a restore waits for, and which one left each call', () => {
    const said = restoreHeldText(
      CODE,
      'A run of SandForge got no answer for a call over records of an object this backup holds, ' +
        'and the org may still be running it, which would come after the restored values. A ' +
        'restore of this org stopped as it was putting back records this backup holds, and the ' +
        'org may still be writing them, which would put the values of that restore over this ' +
        'one’s. Nothing was restored. a cleanup, 1,200 Contact record(s): Bulk API job ' +
        '750000000000001AAA is still deleting them in the org: ask again once it has ended. 2 ' +
        'Contact record(s): their update got no answer: the org may still be running it, which ' +
        'Salesforce lets last ten minutes at most, and what it writes would come after this ' +
        `read: ask again from ${UNTIL}, in about 9 minute(s)`,
      t,
    );
    expect(said).toMatch(
      /^Une exécution de SandForge n'a pas reçu de réponse .* Une restauration de cette org s'est arrêtée .* Rien n'a été restauré\. Un nettoyage, Contact \(1\s200\) : le job Bulk API 750000000000001AAA.* terminé\. Contact \(2\) : l'appel .* environ\.$/,
    );
    expect(said?.split("Rien n'a été restauré.")).toHaveLength(2);
    expect(said).not.toContain('record(s)');
  });

  it('says why a clone is not removed, the calls of one object as one, and from when to ask again', () => {
    const said = callsHoldWords([CONTACTS, LATER], 'removal', t);
    expect(said).toMatch(/^1\s200 lignes Contact sont parties dans des appels, le dernier le /);
    expect(said).toContain(localInstant(LATER.sentAt, 'medium'));
    expect(said).toContain("Rien n'a été supprimé");
    expect(said).toContain(
      `Demandez de nouveau la suppression à partir du ${localInstant(LATER.until, 'medium')}`,
    );
  });

  it('says why a clone is not retried', () => {
    const said = callsHoldWords([{ ...CONTACTS, rows: 1 }], 'retry', t);
    expect(said).toMatch(/^1 ligne Contact est partie dans un appel le /);
    expect(said).toContain("Rien n'a été écrit");
    expect(said).toContain(`Relancez l'exécution à partir du ${localInstant(UNTIL, 'medium')}`);
  });
});

describe('what names no such call', () => {
  it('is left as it came', () => {
    expect(restoreHeldText('BACKUP_BUSY', REFUSED, t)).toBeUndefined();
    expect(restoreHeldText(CODE, 'host words', t)).toBeUndefined();
    expect(callsHoldWords(undefined, 'removal', t)).toBeUndefined();
    expect(callsHoldWords([], 'retry', t)).toBeUndefined();
  });
});

describe('the words of the calls that may still run', () => {
  it.each(Object.entries({ en, fr, de, es, 'pt-BR': ptBR, ja }))(
    'hold every one of them in %s',
    (_language, locale) => {
      const missing = callsRunningKeys().filter(
        (key) =>
          typeof key
            .split('.')
            .reduce<unknown>((at, name) => (at as Record<string, unknown>)?.[name], locale) !==
          'string',
      );
      expect(missing).toEqual([]);
    },
  );
});
