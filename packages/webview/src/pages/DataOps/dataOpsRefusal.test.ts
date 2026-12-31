import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { dataOpsRefusalWordings } from '@sandforge/shared';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { englishOf } from '../../i18n/englishPieces';
import panelCatalogue from '../../i18n/panelCatalogue';
import { handlerErrorWords } from '../../hooks/useMessageResponse';
import { sayErrorsOf } from '../../utils/channelWords';
import { localInstant } from '../../utils/formatters';
import {
  DATAOPS_ERRORS,
  dataOpsErrorWords,
  dataOpsReasonWords,
  dataOpsRefusedWords,
  historyUnreadWords,
  objectReasonWords,
  reasonInPassing,
} from './dataOpsRefusal';

const LOCALES = { en, fr, de, es, ja, 'pt-BR': ptBR };
const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});

/** The text a locale holds under a dotted key. */
const textOf = (catalogue: unknown, key: string): string =>
  key
    .split('.')
    .reduce<unknown>(
      (at, part) => (at as Record<string, unknown> | undefined)?.[part],
      catalogue,
    ) as string;
const holesOf = (text: string): string[] =>
  [...text.matchAll(/\{\{(\w+)/g)].map(([, name]) => name);

/** The words of the page's boxes and buttons, which every sentence is given. */
const LABELS = ['resume', 'abandon', 'inSlices', 'keepValues', 'backupsTab', 'apply', 'reason'];

beforeAll(() => {
  sayErrorsOf(DATAOPS_ERRORS, dataOpsErrorWords);
  i18n.addResourceBundle('fr', 'translation', fr);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});
afterAll(async () => {
  await i18n.changeLanguage('en');
});

/** What the page shows of an error of its channel. */
const shown = (payload: Record<string, unknown>): string =>
  handlerErrorWords('dataops:rollback', DATAOPS_ERRORS, payload).words;

describe('a refusal that comes before the words the page has for it', () => {
  /** The page as it opens: what its tabs bring of its words is not in. */
  const beforeItsTabs = () => {
    i18n.removeResourceBundle('en', 'translation');
    i18n.addResourceBundle(
      'en',
      'translation',
      { ...panelCatalogue, errors: en.errors, dataops: englishOf('dataops', en) },
      true,
      true,
    );
  };
  afterEach(() => {
    i18n.addResourceBundle('en', 'translation', en, true, true);
  });

  it.each([
    ['of a backup', 'DATAOPS_ERROR', 'Backup not found: bk-1', 'dataops.refused.backupGone'],
    ['known by its code', 'EMAILS_NOT_ACCEPTED', 'Emails would leave.', 'dataops.refused.emails'],
  ])('is not said by the page, %s, and is once they are in', (_what, code, message, key) => {
    beforeItsTabs();
    expect(i18n.exists(key)).toBe(false);
    expect(dataOpsErrorWords(code, { message })).toBeUndefined();

    i18n.addResourceBundle('en', 'translation', en, true, true);
    expect(dataOpsErrorWords(code, { message })).toContain(textOf(en, key));
  });

  it('is shown as the extension wrote it, and no key', () => {
    beforeItsTabs();
    const message = 'Backup not found: bk-1';
    expect(shown({ code: 'DATAOPS_ERROR', message })).toBe(message);
  });
});

describe('what the DataOps page is refused, in the interface language', () => {
  it.each(Object.entries(LOCALES))('has words in %s for each sentence', (_locale, catalogue) => {
    for (const { keys, said } of dataOpsRefusalWordings()) {
      for (const key of keys) {
        const text = textOf(catalogue, key);
        expect(text, key).toBeTypeOf('string');
        for (const hole of holesOf(text)) {
          expect([...holesOf(said), ...LABELS], `${key} holds ${hole}`).toContain(hole);
        }
      }
    }
  });

  it('says in French that a restore waits for a call the org may still be running, and until when', async () => {
    await i18n.changeLanguage('fr');
    const until = '2026-10-05T10:20:30Z';
    const said = shown({
      code: 'RESTORE_CALL_UNDERWAY',
      message:
        'A masking of this org stopped as it was writing over records this backup holds, and the ' +
        'org may still be writing them, which would mask them again over the restored values. ' +
        'Nothing was restored. 200 Contact record(s): their update got no answer: the org may ' +
        'still be running it, which Salesforce lets last ten minutes at most, and what it writes ' +
        `would come after this read: ask again from ${until}, in about 8 minute(s)`,
    });
    expect(said).toMatch(
      /^Un masquage de cette org s'est arrêté .* Rien n'a été restauré\. Contact \(200\) : l'appel /,
    );
    expect(said).toContain(`réessayez à partir du ${localInstant(until, 'medium')}`);
    expect(said).not.toMatch(/\{\{|ask again|2026-10-05T/);
  });

  it('says a restore of an open set in French, by the labels of the French buttons', async () => {
    await i18n.changeLanguage('fr');
    const said = shown({
      code: 'SLICE_RUN_OPEN',
      message:
        'Set set-1 is still open: its masking run stopped part way, and resumed it would mask ' +
        'again over what a restore puts back. Give it up first (Abandon), then restore it; or ' +
        'resume it to its end (Resume). Nothing was written.',
    });
    expect(said).toContain('Cet ensemble est encore ouvert');
    expect(said).toContain(`« ${fr.dataops.slices.open.abandon} »`);
    expect(said).toContain(`« ${fr.common.resumeRun} »`);
    expect(said).not.toContain('Give it up');
  });

  it('says a restore of people erased since its backup, by the label of the box that lets it', async () => {
    await i18n.changeLanguage('fr');
    const said = shown({
      code: 'RESTORE_PREDATES_ERASURE',
      message: 'host words, tick “Bring back the people erased since”',
      erasedSince: { objects: ['Contact'], at: '2026-12-03T14:42:47.871Z' },
    });
    expect(said).toContain(`« ${fr.dataops.restoreConfirm.erasedSince.accept} »`);
    expect(said).not.toContain('host words');
  });

  it('says a restore into a refreshed sandbox without the ids of its orgs, and how to accept it', async () => {
    const refused = (end: string): string =>
      shown({
        code: 'ORG_REPLACED_SINCE_BACKUP',
        message:
          'Restore not run: Acme UAT answers as org 00D000000000002AAA, not as org ' +
          `00D000000000001AAA, which backup b-1 was taken from, ${end}`,
      });
    await i18n.changeLanguage('fr');
    const declined = refused('and the restore into the org it is now was not confirmed.');
    expect(declined).toContain('Acme UAT a été rafraîchie');
    expect(declined).toContain("rien n'a été écrit");
    expect(declined).not.toMatch(/00D|b-1|Restore/);
    const unasked = refused('and nothing here can ask whether to restore into the org it is now.');
    expect(unasked).toContain('Acme UAT a été rafraîchie');
    expect(unasked).toContain('Developer: Reload Window');
    expect(unasked).not.toMatch(/00D|b-1/);
  });

  it('names the button of the editor’s question as the editor shows it, in every language', () => {
    for (const [locale, catalogue] of Object.entries(LOCALES)) {
      const suffix = locale === 'en' ? '' : `.${locale.toLowerCase()}`;
      const editor = JSON.parse(
        readFileSync(
          path.join(__dirname, `../../../../extension/l10n/bundle.l10n${suffix}.json`),
          'utf8',
        ),
      ) as Record<string, string>;
      for (const key of ['orgReplaced', 'orgReplacedUnasked']) {
        expect(textOf(catalogue, `dataops.refused.${key}`), locale).toContain(
          editor['Restore anyway'],
        );
      }
    }
  });

  it('says how many emails would go out past what is left, limit by limit, and offers no mute', async () => {
    await i18n.changeLanguage('fr');
    const said = shown({
      code: 'EMAILS_EXCEEDED',
      message:
        'This masking would make Acme UAT send about 1,200 single emails (2 per Contact), 5 of ' +
        '15 left today; about 40 workflow emails (1 per Lead; its email alerts among them, as a ' +
        'Developer Edition counts them), 0 of 10 left today: past them, each record whose flow ' +
        "fails in the save is refused (CANNOT_EXECUTE_FLOW_TRIGGER), and the org's own emails " +
        'stop for the rest of the day. Turn off what sends them, or mask fewer records. Nothing ' +
        'was written.',
    }).replace(/[\u00a0\u202f]/g, ' ');
    expect(said).toContain(
      'environ 1 200 e-mails individuels, 5 sur 15 restants ; environ 40 e-mails de workflow, 0 sur 10 restants',
    );
    expect(said).toContain(fr.dataops.refused.emailsWay);
    expect(said).not.toContain('sourdine');
    expect(said.match(/Rien n'a été modifié/g)).toHaveLength(1);
  });

  it('says one run at a time of an org a backup is running on, not to delete its backups', async () => {
    await i18n.changeLanguage('fr');
    expect(
      shown({
        code: 'BACKUP_BUSY',
        message:
          'A backup or rollback operation is already running for org org-1. Please wait for it to ' +
          'complete.',
      }),
    ).toBe(fr.dataops.refused.busy);
    expect(
      shown({
        code: 'BACKUP_BUSY',
        message:
          'A backup or rollback operation is already running for org org-1. Delete its backups ' +
          'once it has ended.',
      }),
    ).toBe(fr.common.refusal.backupBusy);
  });

  it('says every reason an act was refused for, and once that nothing was done', async () => {
    await i18n.changeLanguage('fr');
    const refused = fr.dataops.refused;
    expect(
      shown({
        code: 'AUTOMATION_NOT_ACCEPTED',
        message: 'Acme UAT runs 2 flows as the masking writes. Nothing was written.',
        alsoRefused: [
          { code: 'EMAILS_NOT_ACCEPTED', message: 'Acme UAT delivers emails.' },
          { code: 'OTHER', message: 'In the words of the host.' },
        ],
      }),
    ).toBe(
      `${refused.automation} ${refused.emails} In the words of the host. ${refused.nothingDone}`,
    );
  });

  it('keeps the guard reason in its own sentence', async () => {
    await i18n.changeLanguage('fr');
    expect(
      dataOpsReasonWords('Operation blocked by Production Guard: the org is live', t),
    ).toContain('Sa raison : the org is live');
  });

  it('says in French the reason a refusal gives, when SandForge wrote that one too', async () => {
    await i18n.changeLanguage('fr');
    // What the snapshot of a masking holds of each object it is short of.
    const partial = shown({
      code: 'ANONYMIZE_FAILED',
      message:
        'Snapshot b-1 holds only part of the records the run would mask, so nothing was masked: ' +
        'a restore could not put back the rest (Contact 5000 of 12345 (stopped at the cap), Lead ' +
        'none (the backup stopped before it)).',
    });
    expect(partial.replace(/\s/gu, ' ')).toBe(
      "Une partie seulement des valeurs a pu être conservée d'abord (Contact, 5 000 sur 12 345 " +
        "(la sauvegarde s'est arrêtée à son plafond) ; Lead, aucun (la sauvegarde s'est arrêtée " +
        'avant)), et une restauration ne pourrait pas remettre le reste : ' +
        "rien n'a été masqué.",
    );
    // Another refusal, which holds the words of the disk.
    const unwritten = dataOpsReasonWords(
      'No snapshot was taken, so nothing was masked: The backup could not be written to disk: ' +
        'ENOSPC: no space left on device',
      t,
    );
    expect(unwritten?.replace(/\s/gu, ' ')).toBe(
      "Les valeurs n'ont pas pu être conservées d'abord, donc rien n'a été masqué : La " +
        "sauvegarde n'a pas pu être écrite sur le disque : ENOSPC: no space left on device",
    );
    // Why a file kept of a Sync run does not read.
    const unread = dataOpsReasonWords(
      'The restore needs what this machine keeps of the Sync run r-1, to tell the records ' +
        'changed since from those it wrote. What the removals of the run r-1 did is kept in ' +
        '/runs/r-1.removal.json, which does not read (it is not JSON). Put that file back as it ' +
        'was; without it, move it away, and the run is read as one no removal deleted anything ' +
        'of. Nothing was restored.',
      t,
    );
    expect(unread).toContain("Le fichier est /runs/r-1.removal.json (ce n'est pas du JSON).");
  });

  it('says what stopped a masking part way, its counts beside it', async () => {
    await i18n.changeLanguage('fr');
    const said = shown({
      code: 'ANONYMIZE_FAILED',
      message: 'host words',
      maskingStopped: {
        cause: 'refused',
        org: 'Acme UAT',
        said: 'The masking run was cancelled before it wrote anything.',
        masked: 0,
        nothingToMask: 0,
        left: [{ objectApiName: 'Contact', records: 3 }],
      },
    });
    expect(said).toContain('Le masquage a été arrêté avant');
    expect(said).toContain('Contact 3');
  });

  it('says in French why a masking left stopped keeps records from being put back, and what to do', async () => {
    await i18n.changeLanguage('fr');
    expect(
      shown({
        message:
          'No more Contact records were put back: a masking left stopped on this org would leave ' +
          'them unmasked once resumed. Where it stopped could not be kept (ENOSPC): free room on ' +
          'the disk. Then start this again.',
      }),
    ).toBe(
      "Plus aucun enregistrement Contact n'a été remis : un masquage resté arrêté sur cette org " +
        "les laisserait non masqués une fois repris. L'endroit où il s'est arrêté n'a pas pu être " +
        'gardé sur cette machine (ENOSPC) : libérez de la place sur le disque. Relancez ensuite.',
    );
  });

  it('says why one object could not be read, or leaves it to the words of the org', async () => {
    await i18n.changeLanguage('fr');
    expect(objectReasonWords('Vote cannot be queried.', t)).toBe(
      'Vote ne peut pas être interrogé.',
    );
    expect(objectReasonWords('INVALID_TYPE: no such column', t)).toBe(
      'INVALID_TYPE: no such column',
    );
  });

  it('says a reading the org refused by what to do, never by its statement', async () => {
    await i18n.changeLanguage('fr');
    const refused =
      "INVALID_FIELD: \nSELECT Id, Ssn__c FROM Lead\n           ^\nERROR at Row:1:Column:12\nNo such column 'Ssn__c' on entity 'Lead'.";
    const words = objectReasonWords(refused, t);
    expect(words).toContain('ne voit pas le champ Ssn__c de Lead (INVALID_FIELD)');
    expect(historyUnreadWords(refused, t)).toBe(words);
    expect(historyUnreadWords('no access to Chatter', t)).toBe(
      i18n.t('dataops.history.unread', { reason: 'no access to Chatter' }),
    );
    // Within a sentence that says what to do itself: the code and why, no statement.
    expect(reasonInPassing(refused, t)).toBe(
      "INVALID_FIELD: No such column 'Ssn__c' on entity 'Lead'.",
    );
    expect(historyUnreadWords(`its lines were not counted: ${refused}`, t)).toBe(
      i18n.t('dataops.history.linesNotCounted', { why: words }),
    );
    // The banner of an act too; one with no statement is said as on every page.
    expect(shown({ code: 'DSR_SEARCH_FAILED', message: refused })).toBe(words);
    expect(shown({ code: 'DSR_SEARCH_FAILED', message: 'QUERY_TIMEOUT: too long' })).toBe(
      'QUERY_TIMEOUT: too long',
    );
  });

  it('leaves what it does not know to the words of every page, or of the host', () => {
    expect(dataOpsRefusedWords({ code: 'DML_FAILED', message: 'UNABLE_TO_LOCK_ROW' }, t)).toBe(
      undefined,
    );
    expect(shown({ code: 'DML_FAILED', message: 'UNABLE_TO_LOCK_ROW' })).toBe('UNABLE_TO_LOCK_ROW');
    expect(shown({ code: 'TEMPLATE_NOT_FOUND', message: 'host words' })).toBe(
      en.common.refusal.templateNotFound,
    );
  });
});
